"""
Checks an .apkg must pass before its collection is opened.

A deck can be one a user uploaded as-is, so the archive and the SQLite file
inside it are untrusted. Every script that opens one runs these checks, so a
fix lands in one place.
"""

import re
import sqlite3

COLLECTION_FILES = ("collection.anki21", "collection.anki2")
COMPRESSED_COLLECTION = "collection.anki21b"

# The same caps the deck preview applies (extractApkg.ts).
MAX_TOTAL_BYTES = 1024 * 1024 * 1024
MAX_COLLECTION_BYTES = 512 * 1024 * 1024
MAX_ENTRIES = 65536
# trusted_schema (3.31) and the schema-load name check (3.33) are what make an
# uploaded schema safe to open; an older SQLite refuses rather than drop them.
MIN_SQLITE = (3, 33, 0)


class RefusedArchive(Exception):
    """The archive is over the size or entry caps, or its schema is not Anki's."""


def check_limits(entries):
    if sqlite3.sqlite_version_info < MIN_SQLITE:
        raise RefusedArchive("sqlite too old to open an uploaded collection")
    if len(entries) > MAX_ENTRIES:
        raise RefusedArchive("too many entries")
    if sum(entry.file_size for entry in entries) > MAX_TOTAL_BYTES:
        raise RefusedArchive("too large")
    for entry in entries:
        if entry.filename in COLLECTION_FILES and entry.file_size > MAX_COLLECTION_BYTES:
            raise RefusedArchive("collection too large")
    names = [entry.filename for entry in entries if entry.filename in COLLECTION_FILES]
    if len(names) != len(set(names)):
        raise RefusedArchive("repeated collection entry")


def check_schema(connection):
    """
    Only Anki's shape is accepted: col is a plain table with one row and
    nothing attached to it (no index, trigger, generated column or check), and
    no trigger anywhere. Anything else could run work while the collection is
    read or updated. The schema text is read too, since the type and name
    columns of sqlite_master can be rewritten.
    """
    rows = connection.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE lower(tbl_name) = 'col'"
    ).fetchall()
    if [(kind, name) for kind, name, _ in rows] != [("table", "col")]:
        raise RefusedArchive("unexpected schema on col")
    table_sql = (rows[0][2] or "").upper()
    if "VIRTUAL" in table_sql or "CHECK" in table_sql or "GENERATED" in table_sql:
        raise RefusedArchive("unexpected col table")
    if any(column[6] != 0 for column in connection.execute("PRAGMA table_xinfo(col)")):
        raise RefusedArchive("generated column on col")
    if connection.execute("PRAGMA index_list(col)").fetchall():
        raise RefusedArchive("index on col")
    # Anki's schema never says TRIGGER, so the word anywhere refuses: no
    # comment or quoting trick in the statement text can hide one.
    for (sql,) in connection.execute("SELECT sql FROM sqlite_master"):
        if sql and re.search(r"TRIGGER", sql, re.I):
            raise RefusedArchive("collection has triggers")
    if connection.execute("SELECT 1 FROM sqlite_master WHERE lower(type) = 'trigger'").fetchone():
        raise RefusedArchive("collection has triggers")
    if connection.execute("SELECT count(*) FROM col").fetchone()[0] != 1:
        raise RefusedArchive("col must hold one row")
