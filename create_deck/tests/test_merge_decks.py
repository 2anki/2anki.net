import importlib.util as _ilu
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

from helpers import untrusted_apkg
from helpers.n2a_model import stable_entry_id

anki = pytest.importorskip("anki")
from anki.collection import (
    Collection,
    ExportAnkiPackageOptions,
    ImportAnkiPackageRequest,
)

_spec = _ilu.spec_from_file_location(
    "create_deck_merge_decks_unit",
    Path(__file__).parents[1] / "merge_decks.py",
)
merge = _ilu.module_from_spec(_spec)
_spec.loader.exec_module(merge)

_build_spec = _ilu.spec_from_file_location(
    "create_deck_script_merge_build",
    Path(__file__).parents[1] / "create_deck.py",
)
_build = _ilu.module_from_spec(_build_spec)
_build_spec.loader.exec_module(_build)

REPO_ROOT = Path(__file__).parents[2]
TEMPLATE_DIR = str(REPO_ROOT / "src" / "templates") + os.sep
FIXTURE = Path(__file__).parents[1] / "fixtures" / "Table-crash-empty-back" / "deck_info.json"
SCRIPT = Path(__file__).parents[1] / "merge_decks.py"
SHARED_NOTETYPE_ID = 1_700_000_000_001
EXPORT = ExportAnkiPackageOptions(
    with_scheduling=True, with_deck_configs=False, with_media=True, legacy=True
)


def _notetype(collection, *, mod, fields=("Front", "Back"), css=".card {}"):
    models = collection.models
    notetype = models.new("n2a-basic")
    for field in fields:
        new_field = models.new_field(field)
        new_field["id"] = stable_entry_id("n2a-basic", field)
        models.add_field(notetype, new_field)
    template = models.new_template("Card 1")
    template["id"] = stable_entry_id("n2a-basic", "Card 1")
    template["qfmt"] = "{{%s}}" % fields[0]
    template["afmt"] = "{{FrontSide}}<hr id=answer>{{%s}}" % fields[1]
    models.add_template(notetype, template)
    notetype["id"] = SHARED_NOTETYPE_ID
    notetype["originalId"] = SHARED_NOTETYPE_ID
    notetype["css"] = css
    models.update(notetype, preserve_usn=True, skip_checks=True)
    stored = models.get(SHARED_NOTETYPE_ID)
    stored["mod"] = mod
    models.update(stored, preserve_usn=True, skip_checks=True)
    return models.get(SHARED_NOTETYPE_ID)


def _deck(tmp_path, name, notes, *, mod=1_700_000_000, media=None, **notetype_options):
    """notes: (guid, front, back[, deck name]) tuples."""
    work = tmp_path / f"build-{name.replace(':', '_')}-{len(list(tmp_path.iterdir()))}"
    work.mkdir()
    collection = Collection(str(work / "collection.anki2"))
    try:
        notetype = _notetype(collection, mod=mod, **notetype_options)
        for filename, data in (media or {}).items():
            (Path(collection.media.dir()) / filename).write_bytes(data)
        for guid, front, back, *deck_name in notes:
            deck_id = collection.decks.id(deck_name[0] if deck_name else name)
            note = collection.new_note(notetype)
            note.fields[0] = front
            note.fields[1] = back
            note.guid = guid
            collection.add_note(note, deck_id)
        out = tmp_path / f"{work.name}.apkg"
        collection.export_anki_package(out_path=str(out), options=EXPORT, limit=None)
    finally:
        collection.close()
    return str(out)


def _open(tmp_path, apkg, label="read"):
    collection = Collection(str(tmp_path / f"{label}.anki2"))
    collection.import_anki_package(ImportAnkiPackageRequest(package_path=apkg))
    return collection


def _deck_names(collection):
    return sorted(
        deck.name for deck in collection.decks.all_names_and_ids() if deck.name != "Default"
    )


def _merge(tmp_path, sources, parent="2anki"):
    out = tmp_path / "merged.apkg"
    results = merge.merge_decks(str(out), parent, sources)
    return str(out), results


def test_each_source_deck_becomes_a_subdeck_of_the_parent_with_its_own_subdecks(tmp_path):
    biology = _deck(
        tmp_path,
        "Biology",
        [("g-1", "Cell", "Unit of life"), ("g-2", "Mitosis", "Division", "Biology::Week 1")],
    )
    pharmacology = _deck(tmp_path, "Pharmacology", [("g-3", "Aspirin", "COX inhibitor")])

    out, results = _merge(tmp_path, [(biology, "Biology"), (pharmacology, "Pharmacology")])

    assert results == [
        {"index": 0, "status": "merged", "notes": 2, "duplicates": 0},
        {"index": 1, "status": "merged", "notes": 1, "duplicates": 0},
    ]
    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == [
            "2anki",
            "2anki::Biology",
            "2anki::Biology::Week 1",
            "2anki::Pharmacology",
        ]
        assert collection.note_count() == 3
        assert len(collection.find_cards('"deck:2anki::Biology::Week 1"')) == 1
    finally:
        collection.close()


def test_a_note_an_earlier_source_brought_is_counted_as_a_duplicate_not_added_twice(tmp_path):
    first = _deck(tmp_path, "First", [("shared", "Q", "A"), ("only-first", "Q1", "A1")])
    second = _deck(tmp_path, "Second", [("shared", "Q", "A"), ("only-second", "Q2", "A2")])

    out, results = _merge(tmp_path, [(first, "First"), (second, "Second")])

    assert results[1] == {"index": 1, "status": "merged", "notes": 1, "duplicates": 1}
    collection = _open(tmp_path, out)
    try:
        assert collection.note_count() == 3
        assert len(collection.find_cards('"deck:2anki::First"')) == 2
        assert len(collection.find_cards('"deck:2anki::Second"')) == 1
    finally:
        collection.close()


def test_the_newest_copy_of_a_shared_note_type_wins(tmp_path):
    older = _deck(tmp_path, "Older", [("a", "Q", "A")], mod=1_700_000_000, css=".old {}")
    newer = _deck(tmp_path, "Newer", [("b", "Q", "A")], mod=1_800_000_000, css=".new {}")
    oldest_last = _deck(tmp_path, "Last", [("c", "Q", "A")], mod=1_600_000_000, css=".last {}")

    out, _ = _merge(tmp_path, [(older, "Older"), (newer, "Newer"), (oldest_last, "Last")])

    collection = _open(tmp_path, out)
    try:
        notetypes = [nt for nt in collection.models.all() if nt["name"] == "n2a-basic"]
        assert [(nt["id"], nt["css"], nt["mod"]) for nt in notetypes] == [
            (SHARED_NOTETYPE_ID, ".new {}", 1_800_000_000)
        ]
    finally:
        collection.close()


def test_a_note_type_with_the_same_id_but_another_shape_is_kept_as_its_own(tmp_path):
    basic = _deck(tmp_path, "Basic", [("a", "Q", "A")])
    reshaped = _deck(
        tmp_path, "Reshaped", [("b", "Q", "A")], fields=("Question", "Answer"), mod=1_800_000_000
    )

    out, _ = _merge(tmp_path, [(basic, "Basic"), (reshaped, "Reshaped")])

    collection = _open(tmp_path, out)
    try:
        field_sets = sorted(
            tuple(field["name"] for field in nt["flds"])
            for nt in collection.models.all()
            if nt["name"].startswith("n2a-basic")
        )
        assert field_sets == [("Front", "Back"), ("Question", "Answer")]
        reshaped_note = collection.get_note(collection.find_notes('"deck:2anki::Reshaped"')[0])
        assert reshaped_note.keys() == ["Question", "Answer"]
    finally:
        collection.close()


def test_a_media_name_taken_by_other_bytes_is_renamed_and_its_reference_follows(tmp_path):
    first = _deck(
        tmp_path, "First", [("a", '<img src="cell.png">', "A")], media={"cell.png": b"first-bytes"}
    )
    same = _deck(
        tmp_path, "Same", [("b", '<img src="cell.png">', "B")], media={"cell.png": b"first-bytes"}
    )
    other = _deck(
        tmp_path, "Other", [("c", '<img src="cell.png">', "C")], media={"cell.png": b"other-bytes"}
    )

    out, _ = _merge(tmp_path, [(first, "First"), (same, "Same"), (other, "Other")])

    with zipfile.ZipFile(out) as archive:
        media_map = json.loads(archive.read("media"))
        stored = {name: archive.read(number) for number, name in media_map.items()}
    assert sorted(stored.values()) == [b"first-bytes", b"other-bytes"]
    collection = _open(tmp_path, out)
    try:
        other_front = collection.get_note(collection.find_notes('"deck:2anki::Other"')[0])["Front"]
        renamed = next(name for name, data in stored.items() if data == b"other-bytes")
        assert renamed != "cell.png"
        assert other_front == f'<img src="{renamed}">'
        first_front = collection.get_note(collection.find_notes('"deck:2anki::First"')[0])["Front"]
        assert first_front == '<img src="cell.png">'
    finally:
        collection.close()


def test_two_sources_with_the_same_deck_name_get_numbered_subdecks(tmp_path):
    first = _deck(tmp_path, "Biology", [("a", "Q", "A")])
    second = _deck(tmp_path, "Biology", [("b", "Q", "A"), ("c", "Q", "A", "Biology::Week 1")])

    out, _ = _merge(tmp_path, [(first, "Biology"), (second, "Biology")])

    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == [
            "2anki",
            "2anki::Biology",
            "2anki::Biology (2)",
            "2anki::Biology (2)::Week 1",
        ]
    finally:
        collection.close()


def test_cards_in_a_default_deck_move_to_a_subdeck_named_after_the_source(tmp_path):
    loose = _deck(tmp_path, "Default", [("a", "Q", "A")])
    named = _deck(tmp_path, "Named", [("b", "Q", "A")])

    out, _ = _merge(tmp_path, [(loose, "Loose notes"), (named, "Named")])

    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == ["2anki", "2anki::Loose notes", "2anki::Named"]
        assert collection.find_cards("did:1") == []
    finally:
        collection.close()


def _with_collection_change(tmp_path, apkg, statement=None, extra=None):
    extract = tmp_path / f"edit-{len(list(tmp_path.iterdir()))}"
    extract.mkdir()
    with zipfile.ZipFile(apkg) as archive:
        archive.extractall(extract)
    if statement is not None:
        db_path = extract / "collection.anki2"
        connection = sqlite3.connect(db_path)
        connection.execute(statement)
        connection.commit()
        connection.close()
    out = tmp_path / f"{extract.name}.apkg"
    with zipfile.ZipFile(out, "w") as archive:
        for entry in extract.iterdir():
            archive.write(entry, entry.name)
        for name, data in (extra or {}).items():
            archive.writestr(name, data)
    return str(out)


def test_a_source_with_a_trigger_is_refused_and_the_rest_still_merge(tmp_path):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    trapped = _with_collection_change(
        tmp_path,
        _deck(tmp_path, "Trapped", [("b", "Q", "A")]),
        "CREATE TRIGGER grow AFTER UPDATE ON notes BEGIN SELECT 1; END",
    )

    out, results = _merge(tmp_path, [(good, "Good"), (trapped, "Trapped")])

    assert results[1] == {"index": 1, "status": "refused", "reason": "collection has triggers"}
    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == ["2anki", "2anki::Good"]
    finally:
        collection.close()


def test_a_compressed_collection_is_refused(tmp_path):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    compressed = _with_collection_change(
        tmp_path,
        _deck(tmp_path, "Compressed", [("b", "Q", "A")]),
        extra={"collection.anki21b": b"zstd"},
    )

    _, results = _merge(tmp_path, [(good, "Good"), (compressed, "Compressed")])

    assert results[1] == {"index": 1, "status": "refused", "reason": "compressed collection"}


def _only_entries(tmp_path, apkg, names):
    out = tmp_path / f"only-{len(list(tmp_path.iterdir()))}.apkg"
    with zipfile.ZipFile(apkg) as source, zipfile.ZipFile(out, "w") as archive:
        for name in names:
            archive.writestr(name, source.read(name))
    return str(out)


def _understate_size(apkg, name, declared):
    data = bytearray(Path(apkg).read_bytes())
    with zipfile.ZipFile(apkg) as archive:
        local_header = archive.getinfo(name).header_offset
    data[local_header + 22 : local_header + 26] = declared.to_bytes(4, "little")
    encoded = name.encode()
    central = data.find(b"PK\x01\x02")
    while central != -1:
        name_length = int.from_bytes(data[central + 28 : central + 30], "little")
        if bytes(data[central + 46 : central + 46 + name_length]) == encoded:
            data[central + 24 : central + 28] = declared.to_bytes(4, "little")
        central = data.find(b"PK\x01\x02", central + 4)
    Path(apkg).write_bytes(bytes(data))
    return apkg


def _note_count(collection):
    return len(collection.find_notes(""))


def test_a_source_holding_only_a_trapped_collection_anki2_cannot_touch_the_combined_deck(tmp_path):
    trapped = _with_collection_change(
        tmp_path,
        _deck(tmp_path, "Trapped", [("t", "Q", "A")]),
        "CREATE TRIGGER grow AFTER UPDATE ON notes BEGIN SELECT 1; END",
    )
    only_legacy = _only_entries(tmp_path, trapped, ["collection.anki2"])
    good = _deck(tmp_path, "Good", [("a", "Q", "A"), ("b", "Q2", "A2")])

    out, results = _merge(tmp_path, [(only_legacy, "Trapped"), (good, "Good")])

    assert results == [
        {"index": 0, "status": "refused", "reason": "collection has triggers"},
        {"index": 1, "status": "merged", "notes": 2, "duplicates": 0},
    ]
    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == ["2anki", "2anki::Good"]
        assert _note_count(collection) == 2
    finally:
        collection.close()


def test_every_source_keeps_its_notes_when_each_carries_a_collection_anki2(tmp_path):
    first = _deck(tmp_path, "First", [("a", "Q", "A")])
    second = _deck(tmp_path, "Second", [("b", "Q", "A")])
    with zipfile.ZipFile(first) as archive:
        assert "collection.anki2" in archive.namelist()

    out, results = _merge(tmp_path, [(first, "First"), (second, "Second")])

    assert [result["status"] for result in results] == ["merged", "merged"]
    collection = _open(tmp_path, out)
    try:
        assert _deck_names(collection) == ["2anki", "2anki::First", "2anki::Second"]
        assert _note_count(collection) == 2
    finally:
        collection.close()


def test_an_entry_larger_than_its_declared_size_is_refused(tmp_path):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    padded = _with_collection_change(
        tmp_path,
        _deck(tmp_path, "Padded", [("b", "Q", "A")]),
        extra={"0": b"x" * 4096},
    )
    _understate_size(padded, "0", 16)

    _, results = _merge(tmp_path, [(good, "Good"), (padded, "Padded")])

    assert results[1] == {
        "index": 1,
        "status": "refused",
        "reason": "entry does not match its declared size",
    }


def test_the_merge_unpacks_at_most_half_what_one_untrusted_deck_may():
    assert merge.MAX_UNPACKED_BYTES == untrusted_apkg.MAX_TOTAL_BYTES // 2


def test_the_byte_cap_counts_every_source_together(tmp_path, monkeypatch):
    first = _deck(tmp_path, "First", [("a", "Q", "A")])
    second = _deck(tmp_path, "Second", [("b", "Q", "A")])
    with zipfile.ZipFile(first) as archive:
        one_source = sum(entry.file_size for entry in archive.infolist())
    monkeypatch.setattr(merge, "MAX_UNPACKED_BYTES", one_source + one_source // 2)

    _, results = _merge(tmp_path, [(first, "First"), (second, "Second")])

    assert results[0]["status"] == "merged"
    assert results[1] == {"index": 1, "status": "refused", "reason": "too large"}


def test_the_script_caps_its_file_size_and_address_space():
    probe = (
        "import resource, merge_decks\n"
        "merge_decks.bound_resources()\n"
        "print(resource.getrlimit(resource.RLIMIT_FSIZE)[0])\n"
        "print(resource.getrlimit(resource.RLIMIT_AS)[0])\n"
    )

    completed = subprocess.run(
        [sys.executable, "-c", probe],
        cwd=str(SCRIPT.parent),
        capture_output=True,
        text=True,
        check=True,
    )

    assert [int(line) for line in completed.stdout.split()] == [
        merge.MAX_WRITTEN_FILE_BYTES,
        merge.MAX_ADDRESS_SPACE_BYTES,
    ]


def _replacing(tmp_path, apkg, entries, compress_type=zipfile.ZIP_STORED):
    out = tmp_path / f"replaced-{len(list(tmp_path.iterdir()))}.apkg"
    with zipfile.ZipFile(apkg) as source, zipfile.ZipFile(out, "w") as archive:
        for name in source.namelist():
            if name not in entries:
                archive.writestr(name, source.read(name))
        for name, data in entries.items():
            archive.writestr(name, data, compress_type=compress_type)
    return str(out)


@pytest.mark.parametrize(
    "media_map, entries",
    [
        ('{"0": "a.png", "00": "b.png"}', {"0": b"x"}),
        ('{"0": "a.png", "0": "b.png"}', {"0": b"x"}),
        ('{" 0": "a.png"}', {"0": b"x"}),
        ('{"1": "a.png"}', {"0": b"x"}),
        ('{"0": 5}', {"0": b"x"}),
        ('["a.png"]', {"0": b"x"}),
        ("not json", {"0": b"x"}),
    ],
)
def test_a_media_map_that_is_not_one_name_per_stored_entry_is_refused(
    tmp_path, media_map, entries
):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    aliased = _replacing(
        tmp_path,
        _deck(tmp_path, "Aliased", [("b", "Q", "A")]),
        {"media": media_map.encode(), **entries},
    )

    _, results = _merge(tmp_path, [(good, "Good"), (aliased, "Aliased")])

    assert results[1] == {"index": 1, "status": "refused", "reason": "media map refused"}


def test_a_media_map_over_its_cap_is_refused(tmp_path, monkeypatch):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    with_media = _deck(
        tmp_path, "Media", [("b", '<img src="cell.png">', "A")], media={"cell.png": b"bytes"}
    )
    monkeypatch.setattr(merge, "MAX_MEDIA_MAP_BYTES", 4)

    _, results = _merge(tmp_path, [(good, "Good"), (with_media, "Media")])

    assert results[1] == {"index": 1, "status": "refused", "reason": "media map refused"}


@pytest.mark.parametrize("compress_type", [zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA])
def test_an_entry_compressed_another_way_than_stored_or_deflated_is_refused(
    tmp_path, compress_type
):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    exotic = _replacing(
        tmp_path,
        _deck(tmp_path, "Exotic", [("b", "Q", "A")]),
        {"0": b"x" * 64},
        compress_type,
    )

    _, results = _merge(tmp_path, [(good, "Good"), (exotic, "Exotic")])

    assert results[1] == {"index": 1, "status": "refused", "reason": "unsupported compression"}


def _build_2anki_deck(tmp_path):
    build_dir = tmp_path / "real-build"
    build_dir.mkdir()
    shutil.copy(FIXTURE, build_dir / "deck_info.json")
    previous_dir = os.getcwd()
    os.chdir(build_dir)
    try:
        return _build.build_one_deck(str(build_dir / "deck_info.json"), TEMPLATE_DIR)
    finally:
        os.chdir(previous_dir)


def test_importing_the_combined_deck_after_one_source_leaves_imported_cards_in_place(tmp_path):
    real = _build_2anki_deck(tmp_path)
    cloze = _deck(tmp_path, "Cloze", [("cz", "{{c1::Paris}} is in France", "")])
    out, results = _merge(tmp_path, [(real, "Projects"), (cloze, "Cloze")])
    assert [result["status"] for result in results] == ["merged", "merged"]

    user = Collection(str(tmp_path / "user.anki2"))
    try:
        user.import_anki_package(ImportAnkiPackageRequest(package_path=real))
        notes_before = user.note_count()
        decks_before = {
            card_id: user.get_card(card_id).did for card_id in user.find_cards("")
        }

        log = user.import_anki_package(ImportAnkiPackageRequest(package_path=out)).log

        assert len(log.conflicting) == 0
        assert user.note_count() == notes_before + 1
        assert all(user.get_card(card_id).did == did for card_id, did in decks_before.items())
        assert "2anki::Cloze" in _deck_names(user)
    finally:
        user.close()


def test_the_script_prints_one_result_per_source_and_exits_3_when_nothing_merged(tmp_path):
    good = _deck(tmp_path, "Good", [("a", "Q", "A")])
    compressed = _with_collection_change(tmp_path, good, extra={"collection.anki21b": b"zstd"})
    out = tmp_path / "script.apkg"

    completed = subprocess.run(
        [sys.executable, str(SCRIPT), str(out), "2anki", compressed, "Compressed"],
        cwd=str(SCRIPT.parent),
        capture_output=True,
        text=True,
        check=False,
    )

    assert completed.returncode == merge.NOTHING_MERGED
    assert [json.loads(line) for line in completed.stdout.splitlines()] == [
        {"index": 0, "status": "refused", "reason": "compressed collection"}
    ]
    assert not out.exists()
