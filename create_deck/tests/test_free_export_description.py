import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "create_deck" / "create_deck.py"
IO_SCRIPT = REPO_ROOT / "create_deck" / "create_io_deck.py"
TEMPLATE_DIR = str(REPO_ROOT / "src" / "templates") + os.sep
CREDIT = 'Created with <a href="https://2anki.net/?ref=deck">2anki.net</a>'
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082"
)


def _collection(apkg_path):
    with zipfile.ZipFile(apkg_path) as archive:
        db_bytes = archive.read("collection.anki21")
    with tempfile.NamedTemporaryFile(suffix=".anki21", delete=False) as tmp:
        tmp.write(db_bytes)
    return sqlite3.connect(tmp.name)


def _descriptions(apkg_path):
    row = _collection(apkg_path).execute("select decks from col").fetchone()[0]
    return {d["name"]: d["desc"] for d in json.loads(row).values() if d["id"] != 1}


def _fields(apkg_path):
    return "".join(r[0] for r in _collection(apkg_path).execute("select flds from notes"))


def _run(script, workdir, *args):
    result = subprocess.run(
        [sys.executable, str(script), *args],
        cwd=workdir,
        capture_output=True,
        text=True,
        check=True,
    )
    return os.path.join(workdir, result.stdout.strip().splitlines()[-1])


def _build(free_export):
    workdir = tempfile.mkdtemp()
    deck = {
        "id": 4242424242,
        "name": "Biology",
        "cards": [{"name": "front", "back": "back", "number": 0, "tags": [], "media": []}],
        "settings": {"template": "specialstyle"},
    }
    if free_export is not None:
        deck["freeExport"] = free_export
    info = os.path.join(workdir, "deck_info.json")
    with open(info, "w", encoding="utf-8") as handle:
        json.dump([deck], handle)
    return _run(SCRIPT, workdir, info, TEMPLATE_DIR)


def _build_occlusion(free_export):
    workdir = tempfile.mkdtemp()
    with open(os.path.join(workdir, "image_0.png"), "wb") as handle:
        handle.write(PNG)
    rect = {"x": 1, "y": 1, "w": 1, "h": 1, "imgW": 4, "imgH": 4, "label": ""}
    deck = {
        "deckName": "Anatomy",
        "mode": "hide_all",
        "images": [{"imageName": "image_0.png", "header": "", "rects": [rect]}],
        "freeExport": free_export,
    }
    with open(os.path.join(workdir, "deck_info.json"), "w", encoding="utf-8") as handle:
        json.dump(deck, handle)
    return _run(IO_SCRIPT, workdir, workdir)


@pytest.mark.parametrize("build", [_build, _build_occlusion])
def test_free_export_names_2anki_in_the_deck_description_only(build):
    apkg = build(True)

    assert list(_descriptions(apkg).values()) == [CREDIT]
    assert "2anki.net" not in _fields(apkg)


@pytest.mark.parametrize("build", [_build, _build_occlusion])
def test_paid_export_has_an_empty_deck_description(build):
    assert list(_descriptions(build(False)).values()) == [""]


def test_a_payload_without_the_flag_has_an_empty_deck_description():
    assert list(_descriptions(_build(None)).values()) == [""]


def _guids(apkg_path):
    return sorted(r[0] for r in _collection(apkg_path).execute("select guid from notes"))


def test_the_credit_is_one_link_to_the_tagged_home_page():
    anchors = re.findall(r"<[^>]+>", list(_descriptions(_build(True)).values())[0])

    assert anchors == ['<a href="https://2anki.net/?ref=deck">', "</a>"]


@pytest.mark.parametrize("build", [_build, _build_occlusion])
def test_the_credit_leaves_the_note_ids_as_a_paid_export_writes_them(build):
    assert _guids(build(True)) == _guids(build(False))


def test_a_paid_export_imported_over_a_free_one_adds_no_cards(tmp_path):
    from anki.collection import Collection, ImportAnkiPackageRequest

    collection = Collection(str(tmp_path / "collection.anki2"))
    try:
        first = collection.import_anki_package(
            ImportAnkiPackageRequest(package_path=_build(True))
        ).log
        second = collection.import_anki_package(
            ImportAnkiPackageRequest(package_path=_build(False))
        ).log
        description = collection.decks.by_name("Biology")["desc"]
    finally:
        collection.close()

    assert len(first.new) == first.found_notes == 1
    assert len(second.new) == 0
    assert description == CREDIT
