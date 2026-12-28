"""
Builds one or more Anki .apkg files from deck_info.json payloads.

Single-deck mode (legacy):  python create_deck.py <deck_info.json> <template_dir>
Batch mode:                 python create_deck.py --batch <manifest.json>

Manifest shape: [{"input": "/abs/path/deck_info.json", "output": "/abs/path/out.apkg"}, ...]
"""

import html
import json
import sys
import os
from collections import deque

from helpers.cards import get_safe_value
from helpers.deck_description import deck_description
from helpers.get_model import get_custom_model, get_model, resolve_tts_langs
from helpers.get_model_id import get_model_id
from helpers.get_template import get_template
from helpers.guid import guid_for
from helpers.n2a_note import N2ANote
from helpers.read_template import read_template
from helpers.sanitize_tags import sanitize_tags
from helpers.write_apkg import _write_new_apkg
from backend.utils.email_error_alert import operator_error_report, send_error_email

_MAX_BASENAME_BYTES = 200
_MAX_MOD = 2 ** 63


def _clamp_output_path(path: str) -> str:
    directory = os.path.dirname(path)
    basename = os.path.basename(path)
    encoded = basename.encode("utf-8")
    if len(encoded) <= _MAX_BASENAME_BYTES:
        return path
    ext = b".apkg"
    max_stem_bytes = _MAX_BASENAME_BYTES - len(ext)
    stem_bytes = encoded[: -len(ext)] if basename.endswith(".apkg") else encoded
    truncated = stem_bytes[:max_stem_bytes]
    while truncated:
        try:
            stem_str = truncated.decode("utf-8")
            break
        except UnicodeDecodeError:
            truncated = truncated[:-1]
    else:
        stem_str = ""
    new_basename = stem_str + ".apkg"
    return os.path.join(directory, new_basename)


def _pinned_backs_by_guid(data):
    pinned = {}
    for deck in data:
        for card in deck.get("cards", []):
            explicit_guid = card.get("guid")
            if explicit_guid:
                pinned.setdefault(explicit_guid, set()).add(card.get("back", ""))
    return pinned


def _content_guid(key, back, seen, pinned_backs):
    """
    Two cards with the same front + type collapse onto one Anki note by
    default (the content-formula guid ignores the back). When their backs
    differ, that silently drops real content, so every distinct back within
    a (deck, front, type) group gets its own guid — the first keeps the plain
    3-value formula, byte-identical to what prod always produced, and the
    rest add the ordinal as its own hashed value rather than folding it into
    guid_value's text: a separator glued onto the front (e.g. "::2") risks
    colliding with an unrelated card whose actual front already ends that
    way (real content for a programming/tech deck — "std::vector::2" is a
    plausible front). guid_for hashes on the joined, unbounded args tuple, so
    a distinct 4th value can't be typed by a user into the 3-value form.
    A card whose back exactly repeats one already seen in this group reuses
    that back's guid, deliberately: Anki's own duplicate handling is the
    right outcome when the content is truly identical, and nothing is lost.
    `key` is the (deck name, guid_value, card type) group. `seen` is one dict
    per build_one_deck call, so ordinals are assigned in the same order on
    every re-run of the same input, keeping guids stable.
    A guid the ledger pinned on another card in this build is taken unless
    that card has the same back (#5408): a new block sharing a pinned card's
    front would otherwise compute the pinned guid and merge into it in Anki.
    The card gets the lowest ordinal that is neither given in this group nor
    pinned to other backs. `next` is the lowest ordinal neither given nor
    pinned; it only moves up, because a given ordinal stays given. Pinned
    ordinals below it wait, per back, for a card with one of their backs.
    """
    group = seen.setdefault(key, {"by_back": {}, "given": set(), "next": 1, "waiting": {}})
    by_back = group["by_back"]
    if back in by_back:
        return by_back[back]
    guid = _lowest_unpinned_guid(key, group, pinned_backs)
    waiting = group["waiting"].get(back)
    while waiting and waiting[0] in group["given"]:
        waiting.popleft()
    if waiting:
        guid = waiting.popleft()
    else:
        group["next"] += 1
    group["given"].add(guid)
    by_back[back] = guid
    return guid


def _ordinal_guid(key, ordinal):
    return guid_for(*key) if ordinal == 1 else guid_for(*key, ordinal)


def _lowest_unpinned_guid(key, group, pinned_backs):
    guid = _ordinal_guid(key, group["next"])
    while guid in pinned_backs:
        for pinned_back in pinned_backs[guid]:
            group["waiting"].setdefault(pinned_back, deque()).append(guid)
        group["next"] += 1
        guid = _ordinal_guid(key, group["next"])
    return guid


def _media_field_value(media):
    """
    The comma-joined filenames for the note's MyMedia field. An entry is either
    a plain path (parser path) or a {"path", "name"} mapping (AI path); the
    field shows the name the file is bundled under in both cases, never a
    server path.
    """
    return ",".join(
        os.path.basename(entry["name"] if isinstance(entry, dict) else entry)
        for entry in media
    )


def _style_changed_at(settings):
    """
    The unix time the user last changed font size, text colour, alignment or
    code theme, as the server validated it. Anything that is not a plain
    integer counts as never changed.
    """
    value = settings.get("styleChangedAt")
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    if 0 <= value < _MAX_MOD:
        return value
    return 0


def _style_changed_at_for(css, deck_style, style_changed_at):
    """
    Only a note type whose CSS carries the deck style follows a style change;
    the rest keep the pinned mod so the change never overwrites a local edit
    it would not alter (#5043).
    """
    if deck_style and deck_style in (css or ""):
        return style_changed_at
    return 0


def mcq_option_html(option):
    # The MCQ template reads these fields inside a double-quoted JS string, so
    # the plain-text option has to survive both HTML and that string literal.
    # Anki expands [sound:...] and [$] into markup with double quotes before the
    # script runs, so an opening bracket is escaped too.
    escaped = html.escape(option, quote=True).replace('\\', '&#92;').replace('[', '&#91;')
    return ' '.join(escaped.replace('\x1f', ' ').splitlines())


def build_one_deck(data_file, template_dir):
    # pylint: disable=invalid-name,too-many-locals,too-many-branches,too-many-statements,import-outside-toplevel
    """
    Builds a single .apkg from data_file, returns the output path printed by _write_new_apkg.
    All state is local — safe to call repeatedly in a single process.

    UPPER_CASE locals (STYLING, CLOZE_STYLE, FMT_*) are conceptual template constants
    that pylint can't recognize as constants inside a function body. The local-imports
    of io/redirect_stdout are intentional — only used in legacy single-deck CLI mode.
    """
    import io
    from contextlib import redirect_stdout

    CLOZE_STYLE = read_template(template_dir, "cloze_style.css", "", "")

    with open(data_file, "r", encoding="utf-8") as json_file:
        data = json.load(json_file)

    media_files = []
    decks = []
    guid_records = []
    content_guid_seen = {}

    if len(data) == 0:
        return None

    pinned_backs = _pinned_backs_by_guid(data)

    mt = data[0].get("settings", {})
    STYLING = data[0].get('style', "") or ""
    DECK_STYLE = STYLING
    style_changed_at = _style_changed_at(mt)

    cloze_model_name = mt.get('clozeModelName', "n2a-cloze") or "n2a-cloze"
    basic_model_name = mt.get('basicModelName', "n2a-basic") or "n2a-basic"
    input_model_name = mt.get('inputModelName', "n2a-input") or "n2a-input"

    input_model_id = mt.get('inputModelId', get_model_id(input_model_name))
    cloze_model_id = mt.get('clozeModelId', get_model_id(cloze_model_name))
    basic_model_id = mt.get('basicModelId', get_model_id(basic_model_name))
    template = mt.get('template', 'specialstyle')

    FMT_CLOZE_QUESTION = FMT_CLOZE_ANSWER = None
    FMT_INPUT_QUESTION = FMT_INPUT_ANSWER = None
    FMT_QUESTION = FMT_ANSWER = None

    if template == 'specialstyle':
        STYLING += read_template(template_dir, "custom.css", "", "")
    elif template == 'nostyle':
        STYLING = ""
    elif template == 'abhiyan':
        STYLING = read_template(template_dir, 'abhiyan.css', "", "")
        CLOZE_STYLE = read_template(template_dir, "abhiyan_cloze_style.css", "", "")
        FMT_CLOZE_QUESTION = read_template(template_dir, "abhiyan_cloze_front.html", "", "")
        FMT_CLOZE_ANSWER = read_template(template_dir, "abhiyan_cloze_back.html", "", "")
        FMT_QUESTION = read_template(template_dir, "abhiyan_basic_front.html", "", "")
        FMT_ANSWER = read_template(template_dir, "abhiyan_basic_back.html", "", "")
        FMT_INPUT_QUESTION = read_template(template_dir, "abhiyan_input_front.html", "", "")
        FMT_INPUT_ANSWER = read_template(template_dir, "abhiyan_basic_back.html", "", "")
    elif template == 'alex_deluxe':
        STYLING = read_template(template_dir, 'alex_deluxe.css', "", "")
        CLOZE_STYLE = read_template(template_dir, "alex_deluxe_cloze_style.css", "", "")
        FMT_CLOZE_QUESTION = read_template(template_dir, "alex_deluxe_cloze_front.html", "", "")
        FMT_CLOZE_ANSWER = read_template(template_dir, "alex_deluxe_cloze_back.html", "", "")
        FMT_QUESTION = read_template(template_dir, "alex_deluxe_basic_front.html", "", "")
        FMT_ANSWER = read_template(template_dir, "alex_deluxe_basic_back.html", "", "")
        FMT_INPUT_QUESTION = read_template(template_dir, "alex_deluxe_input_front.html", "", "")
        FMT_INPUT_ANSWER = read_template(template_dir, "alex_deluxe_input_back.html", "", "")

    USE_CUSTOM_TEMPLATE = template == 'custom'
    CLOZE_STYLE = CLOZE_STYLE + "\n" + STYLING
    BASIC_STYLE = STYLING
    BASIC_FRONT = FMT_QUESTION
    BASIC_BACK = FMT_ANSWER

    n2aBasic = mt.get("n2aBasic")
    if n2aBasic and USE_CUSTOM_TEMPLATE:
        BASIC_STYLE = n2aBasic["styling"]
        BASIC_FRONT = n2aBasic["front"]
        BASIC_BACK = n2aBasic["back"]

    CLOZE_FRONT = FMT_CLOZE_QUESTION
    CLOZE_BACK = FMT_CLOZE_ANSWER
    n2aCloze = mt.get("n2aCloze")
    if n2aCloze and USE_CUSTOM_TEMPLATE:
        CLOZE_STYLE = n2aCloze["styling"]
        CLOZE_FRONT = n2aCloze["front"]
        CLOZE_BACK = n2aCloze["back"]

    n2aInput = mt.get("n2aInput")
    INPUT_FRONT = FMT_INPUT_QUESTION
    INPUT_BACK = FMT_INPUT_ANSWER
    INPUT_STYLE = STYLING
    if n2aInput and USE_CUSTOM_TEMPLATE:
        INPUT_STYLE = n2aInput["styling"]
        INPUT_FRONT = n2aInput["front"]
        INPUT_BACK = n2aInput["back"]

    HIERARCHY_MODEL_NAME = "n2a-hierarchy"
    hierarchy_model_id = get_model_id(HIERARCHY_MODEL_NAME)
    HIERARCHY_STYLE = (BASIC_STYLE or "") + "\n" + (
        get_template("n2a-hierarchy.json").get("styling") or ""
    )

    mcq_model_name = mt.get('mcqModelName', "n2a-mcq") or "n2a-mcq"
    mcq_model_id = mt.get('mcqModelId', get_model_id(mcq_model_name))
    mcq_settings = {
        "mcqTtsQuestion": mt.get("mcqTtsQuestion", ""),
        "mcqTtsCorrectAnswer": mt.get("mcqTtsCorrectAnswer", ""),
        "mcqTtsExtra": mt.get("mcqTtsExtra", ""),
    }
    front_lang, back_lang = resolve_tts_langs(mt)
    basic_changed_at = _style_changed_at_for(BASIC_STYLE, DECK_STYLE, style_changed_at)
    cloze_changed_at = _style_changed_at_for(CLOZE_STYLE, DECK_STYLE, style_changed_at)
    input_changed_at = _style_changed_at_for(INPUT_STYLE, DECK_STYLE, style_changed_at)
    hierarchy_changed_at = _style_changed_at_for(HIERARCHY_STYLE, DECK_STYLE, style_changed_at)

    for deck in data:
        cards = deck.get("cards", [])
        notes = []
        for card in cards:
            tags = sanitize_tags(card.get('tags', []))
            front = card.get("name", "")
            back = card.get("back", "")
            fields = [front, back, _media_field_value(card["media"])]
            model = get_model(("basic", basic_model_id, basic_model_name,
                               BASIC_STYLE, BASIC_FRONT, BASIC_BACK),
                              front_lang=front_lang, back_lang=back_lang,
                              style_changed_at=basic_changed_at)
            custom_fields = card.get("customFields")
            custom_field_names = card.get("customFieldNames")
            custom_model_name = card.get("customModelName")
            use_custom_model = bool(custom_fields and custom_field_names and custom_model_name)
            if use_custom_model:
                is_cloze_custom = bool(card.get('cloze', False))
                model = get_custom_model(
                    custom_model_name,
                    custom_field_names,
                    is_cloze=is_cloze_custom,
                    css=CLOZE_STYLE if is_cloze_custom else BASIC_STYLE,
                )
                fields = [get_safe_value(value) for value in custom_fields]
            elif card.get('mcq', False):
                options = [mcq_option_html(option) for option in card.get('options', [])]
                correct_indices = card.get('correctIndices', [])
                options_html = "<br>".join(options)
                correct_answer = options[correct_indices[0]] if correct_indices and correct_indices[0] < len(options) else ""
                extra = back
                model = get_model(("mcq", mcq_model_id, mcq_model_name, "", None, None), mcq_settings=mcq_settings)
                fields = [front, options_html, correct_answer, extra]
            elif card.get('cloze', False) and "{{c" in front:
                model = get_model(
                    ("cloze", cloze_model_id, cloze_model_name,
                     CLOZE_STYLE, CLOZE_FRONT, CLOZE_BACK),
                    front_lang=front_lang, back_lang=back_lang,
                    style_changed_at=cloze_changed_at)
            elif card.get('enableInput', False) and card.get('answer', False):
                model = get_model(
                    ("input", input_model_id, input_model_name,
                     INPUT_STYLE, INPUT_FRONT, INPUT_BACK),
                    front_lang=front_lang, back_lang=back_lang,
                    style_changed_at=input_changed_at)
                fields = [
                    front.replace("{{type:Input}}", ""),
                    back,
                    card["answer"],
                    _media_field_value(card["media"]),
                ]
            elif card.get('hierarchy', False):
                model = get_model(
                    ("hierarchy", hierarchy_model_id, HIERARCHY_MODEL_NAME,
                     HIERARCHY_STYLE, None, None),
                    front_lang=front_lang, back_lang=back_lang,
                    style_changed_at=hierarchy_changed_at)
                fields = [
                    get_safe_value(card.get("h1", "")),
                    get_safe_value(card.get("h2", "")),
                    get_safe_value(card.get("h3", "")),
                    get_safe_value(front),
                    get_safe_value(back),
                    _media_field_value(card["media"]),
                ]

            if len(fields) > 0:
                fields[0] = get_safe_value(fields[0])
            if len(fields) > 1:
                fields[1] = get_safe_value(fields[1])

            if card["number"] == -1 and "notionId" in card:
                card["number"] = card["notionId"]

            explicit_guid = card.get("guid")
            notion_id = card.get("notionId")
            if explicit_guid:
                guid = explicit_guid
            elif notion_id and not deck.get("useContentGuid"):
                guid = guid_for(notion_id)
            else:
                card_type = "cloze" if card.get("cloze") else ("mcq" if card.get("mcq") else ("input" if card.get("enableInput") else "basic"))
                guid_value = front if card.get('hierarchy', False) else fields[0]
                if card.get("guidFront"):
                    guid_value = get_safe_value(card["guidFront"])
                # frontEscaped is set only on a front the server built with
                # escapeHtml (&amp; &lt; &gt; &quot; &#39;), which leaves no bare
                # "&", so html.unescape restores exactly the text earlier decks
                # keyed on.
                if card.get("frontEscaped", False):
                    guid_value = html.unescape(guid_value)
                guid = _content_guid(
                    (deck.get("guidDeckName") or deck["name"], guid_value, card_type), back, content_guid_seen, pinned_backs
                )
            my_note = N2ANote(model, fields=fields, tags=tags,
                              guid=guid, mod=card.get("mod"))
            guid_records.append({"notionId": notion_id, "guid": guid})
            notes.append(my_note)
            media_files.extend(card["media"])

        decks.append(
            {
                "notes": notes,
                "id": deck["id"],
                "desc": deck_description(deck),
                "name": deck["name"],
            }
        )

    try:
        sidecar_path = os.path.join(os.path.dirname(data_file), "guids.json")
        with open(sidecar_path, "w", encoding="utf-8") as guid_file:
            json.dump(guid_records, guid_file)
    except OSError:
        pass  # best-effort: the ledger skips recording, never fail the build

    buf = io.StringIO()
    with redirect_stdout(buf):
        _write_new_apkg(decks, media_files)
    return buf.getvalue().strip().split('\n')[-1]


def run_batch(manifest_path, template_dir):
    with open(manifest_path, "r", encoding="utf-8") as f:
        entries = json.load(f)

    # One failing entry must not abort the batch: the caller retries entries
    # that produced no output line individually, so report the failure on
    # stderr and keep building the rest (#4028 shipped zero decks because a
    # single bad page killed every deck in its chunk).
    for entry in entries:
        input_path = entry["input"]
        output_path = _clamp_output_path(entry["output"])
        deck_dir = os.path.dirname(input_path)

        original_cwd = os.getcwd()
        try:
            os.chdir(deck_dir)
            apkg_path = build_one_deck(input_path, template_dir)

            if apkg_path and apkg_path != output_path:
                os.replace(apkg_path, output_path)
                apkg_path = output_path

            if apkg_path:
                try:
                    sys.stdout.write(apkg_path + "\n")
                except UnicodeEncodeError:
                    sys.stdout.buffer.write((apkg_path + "\n").encode("utf-8"))
        except Exception as exc:  # pylint: disable=broad-exception-caught
            print(
                f"Failed to build deck from {input_path}: {exc}",
                file=sys.stderr,
            )
        finally:
            os.chdir(original_cwd)


if __name__ == "__main__":
    try:
        if len(sys.argv) < 2:
            raise IOError(
                'missing payload arguments(data file, deck style, template dir)')

        if sys.argv[1] == "--batch":
            if len(sys.argv) < 4:
                raise IOError("--batch requires: manifest_path template_dir")
            run_batch(sys.argv[2], sys.argv[3])
            sys.exit(0)

        if len(sys.argv) < 3:
            print("usage: create_deck.py <deck_info.json> <template_dir>", file=sys.stderr)
            sys.exit(1)

        DATA_FILE = sys.argv[1]
        TEMPLATE_DIR = sys.argv[2]

        original_cwd = os.getcwd()
        apkg_path = build_one_deck(DATA_FILE, TEMPLATE_DIR)
        if apkg_path is None:
            print('No cards generated; exiting cleanly')
            sys.exit(0)
        try:
            sys.stdout.write(apkg_path)
        except UnicodeEncodeError:
            sys.stdout.buffer.write(apkg_path.encode('utf-8'))

    except Exception as e:
        if os.getenv('NODE_ENV') != 'production':
            raise e
        send_error_email(*operator_error_report("deck writer", e))
        raise
