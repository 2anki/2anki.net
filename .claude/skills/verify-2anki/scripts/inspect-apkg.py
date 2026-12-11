#!/usr/bin/env python3
"""Print what an .apkg holds as JSON: collection file, deck names, note count, first notes.

Usage: python3 -I inspect-apkg.py <deck.apkg>
Standard library only, so it runs without the create_deck venv.
"""

import json
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path

COLLECTION_NAMES = ("collection.anki21", "collection.anki2")
FIELD_SEPARATOR = "\x1f"


def deck_names(connection):
    tables = {row[0] for row in connection.execute("select name from sqlite_master where type = 'table'")}
    if "decks" in tables:
        return sorted(row[0] for row in connection.execute("select name from decks"))
    raw = connection.execute("select decks from col").fetchone()[0]
    return sorted(deck["name"] for deck in json.loads(raw).values())


def inspect(apkg_path):
    with zipfile.ZipFile(apkg_path) as archive:
        members = archive.namelist()
        collection = next((name for name in COLLECTION_NAMES if name in members), None)
        if collection is None:
            return {"members": members, "error": "no collection.anki21 or collection.anki2 in the package"}
        with tempfile.TemporaryDirectory() as scratch:
            extracted = Path(archive.extract(collection, scratch))
            connection = sqlite3.connect(str(extracted))
            try:
                notes = [row[0].split(FIELD_SEPARATOR) for row in connection.execute("select flds from notes order by id")]
                return {
                    "members": members,
                    "collection": collection,
                    "decks": deck_names(connection),
                    "note_count": len(notes),
                    "first_notes": notes[:5],
                }
            finally:
                connection.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: inspect-apkg.py <deck.apkg>")
    print(json.dumps(inspect(sys.argv[1]), indent=2, ensure_ascii=False))
