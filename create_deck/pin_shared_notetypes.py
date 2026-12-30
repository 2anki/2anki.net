"""
Writes a copy of an .apkg whose note types carry the shared NOTETYPE_MOD.

Every 2anki note type id is the same for every user, and Anki's default import
replaces a local note type when the incoming one has a newer mod. A deck built
after its owner changed a card style carries that newer mod (#5043), so
importing it from a share link would replace the importer's own style and
local edits. The copy served to other people keeps the pinned mod, so their
note types stay as they are.

Usage: pin_shared_notetypes.py <source.apkg> <destination.apkg>
Exits with NOTHING_TO_PIN, writing nothing, when no note type is newer than
the pinned mod, so the caller serves the original untouched.
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile
import zipfile

from helpers.n2a_model import NOTETYPE_MOD
from helpers.untrusted_apkg import (
    COLLECTION_FILES,
    COMPRESSED_COLLECTION,
    RefusedArchive,
    check_limits,
    check_schema,
)

NOTHING_TO_PIN = 3
REFUSED = 4

MAX_MODELS_BYTES = 8 * 1024 * 1024
COPY_CHUNK_BYTES = 1024 * 1024


def _is_2anki_notetype(notetype):
    """2anki's own note types (server n2a-*, iOS "2anki …"); others keep their mod."""
    name = str(notetype.get("name", ""))
    return name.startswith("n2a") or name.startswith("2anki ")


def _pin_collection(path):
    """Returns whether any note type's mod had to come down."""
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA trusted_schema = OFF")
        kind = connection.execute(
            "SELECT type FROM sqlite_master WHERE name = 'col'"
        ).fetchone()
        if kind is None:
            return False
        check_schema(connection)
        rowid, size = connection.execute(
            "SELECT rowid, length(CAST(models AS BLOB)) FROM col"
        ).fetchone()
        if not size:
            return False
        if size > MAX_MODELS_BYTES:
            raise RefusedArchive("note types too large")
        (raw,) = connection.execute(
            "SELECT models FROM col WHERE rowid = ?", (rowid,)
        ).fetchone()
        models = json.loads(raw)
        newer = [
            nt
            for nt in models.values()
            if _is_2anki_notetype(nt) and nt.get("mod", 0) > NOTETYPE_MOD
        ]
        for notetype in newer:
            notetype["mod"] = NOTETYPE_MOD
        if newer:
            connection.execute(
                "UPDATE col SET models = ? WHERE rowid = ?", (json.dumps(models), rowid)
            )
            connection.commit()
        return bool(newer)
    finally:
        connection.close()


def pin_shared_notetypes(source, destination):
    """Writes the pinned copy; returns False, writing nothing, if none was needed."""
    # Beside the destination, so the caller's cleanup removes it even when
    # this process is killed before its own finally runs.
    work_dir = tempfile.mkdtemp(
        prefix="pin-notetypes-", dir=os.path.dirname(os.path.abspath(destination))
    )
    try:
        with zipfile.ZipFile(source) as archive:
            entries = archive.infolist()
            check_limits(entries)
            if any(entry.filename == COMPRESSED_COLLECTION for entry in entries):
                # The real collection is compressed and the anki2 beside it is a
                # placeholder; pinning that would change nothing that matters.
                return False
            collections = [e for e in entries if e.filename in COLLECTION_FILES]
            pinned = False
            for entry in collections:
                archive.extract(entry, work_dir)
                pinned = _pin_collection(os.path.join(work_dir, entry.filename)) or pinned
            if not pinned:
                return False
            with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as out:
                for entry in entries:
                    if entry.filename in COLLECTION_FILES:
                        out.write(os.path.join(work_dir, entry.filename), entry.filename)
                    else:
                        with archive.open(entry) as source_file, out.open(entry, "w") as target:
                            shutil.copyfileobj(source_file, target, COPY_CHUNK_BYTES)
        return True
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: pin_shared_notetypes.py <source.apkg> <destination.apkg>")
    try:
        if not pin_shared_notetypes(sys.argv[1], sys.argv[2]):
            sys.exit(NOTHING_TO_PIN)
    except RefusedArchive:
        sys.exit(REFUSED)
