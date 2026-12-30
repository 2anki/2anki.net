"""
Combines several of a user's .apkg files into one, each deck under a parent.

Usage: merge_decks.py <out.apkg> <parent> <source.apkg> <name> [<source.apkg> <name> ...]

Each source is imported into a throwaway collection with Anki's own importer,
so Anki decides what a duplicate is: a note whose GUID an earlier source
already brought is not added again and its cards stay where they are; a note
type with the same id and shape keeps the newest copy, and one with the same
id but another shape is added as a new note type; a media name already taken
by other bytes is stored under a new name and that source's fields point at
it. After each import the decks it added move under `<parent>::`, keeping
their own subdecks, and cards it put in Default move to `<parent>::<name>`;
a name an earlier source already took gets a number, as in `Biology (2)`.
The collection is then exported the way write_apkg exports a deck.

A source is read entry by entry into a fresh archive in its own directory,
counting the real bytes against one budget for all sources, and Anki imports
that copy, never the source itself. Only stored and deflated entries are read,
and the media map is rewritten after each of its keys is checked to name one
stored entry. The script caps the size of any file it writes and its address
space.

Prints one JSON object per line on stdout, one per source in argument order:
{"index", "status": "merged", "notes", "duplicates"} or
{"index", "status": "refused", "reason"}. Exits with NOTHING_MERGED, writing
nothing, when no source could be merged.
"""

import io
import json
import os
import resource
import shutil
import sqlite3
import sys
import tempfile
import zipfile
import zlib
from dataclasses import dataclass

from anki.collection import (
    Collection,
    ExportAnkiPackageOptions,
    ImportAnkiPackageOptions,
    ImportAnkiPackageRequest,
)
from anki.decks import DEFAULT_DECK_ID

from helpers import untrusted_apkg
from helpers.untrusted_apkg import (
    COLLECTION_FILES,
    COMPRESSED_COLLECTION,
    RefusedArchive,
    check_limits,
    check_schema,
)

NOTHING_MERGED = 3
DECK_SEPARATOR = "::"
COPY_CHUNK_BYTES = 1024 * 1024
SIZE_MISMATCH = "entry does not match its declared size"
MAX_WRITTEN_FILE_BYTES = 2 * untrusted_apkg.MAX_TOTAL_BYTES
MAX_ADDRESS_SPACE_BYTES = 4 * untrusted_apkg.MAX_TOTAL_BYTES
MAX_UNPACKED_BYTES = untrusted_apkg.MAX_TOTAL_BYTES // 2
MEDIA_MAP = "media"
MAX_MEDIA_MAP_BYTES = 8 * 1024 * 1024
MEDIA_MAP_REFUSED = "media map refused"
READABLE_COMPRESSION = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)

IMPORT_OPTIONS = ImportAnkiPackageOptions(
    with_scheduling=True,
    with_deck_configs=False,
    merge_notetypes=False,
)

EXPORT_OPTIONS = ExportAnkiPackageOptions(
    with_scheduling=True,
    with_deck_configs=False,
    with_media=True,
    legacy=True,
)


@dataclass
class ByteBudget:
    """The bytes every source may unpack to, together."""

    remaining: int

    def spend(self, count):
        self.remaining -= count
        if self.remaining < 0:
            raise RefusedArchive("too large")


def _copy_counted(archive, entry, destination, budget):
    copied = 0
    try:
        with archive.open(entry) as source:
            while chunk := source.read(COPY_CHUNK_BYTES):
                copied += len(chunk)
                if copied > entry.file_size:
                    raise RefusedArchive(SIZE_MISMATCH)
                budget.spend(len(chunk))
                destination.write(chunk)
    except (zipfile.BadZipFile, zlib.error, EOFError) as error:
        raise RefusedArchive(SIZE_MISMATCH) from error
    if copied != entry.file_size:
        raise RefusedArchive(SIZE_MISMATCH)


class ObjectPairs(list):
    """A JSON object's members in order, so a repeated key stays visible."""


def _checked_media_map(archive, entry, budget, stored_names):
    if entry.file_size > MAX_MEDIA_MAP_BYTES:
        raise RefusedArchive(MEDIA_MAP_REFUSED)
    buffer = io.BytesIO()
    _copy_counted(archive, entry, buffer, budget)
    try:
        pairs = json.loads(buffer.getvalue(), object_pairs_hook=ObjectPairs)
        keys = [key for key, _ in pairs] if isinstance(pairs, ObjectPairs) else None
        canonical = keys is not None and all(str(int(key)) == key for key in keys)
    except ValueError as error:
        raise RefusedArchive(MEDIA_MAP_REFUSED) from error
    if (
        not canonical
        or len(keys) != len(set(keys))
        or any(key not in stored_names for key in keys)
        or any(not isinstance(name, str) for _, name in pairs)
    ):
        raise RefusedArchive(MEDIA_MAP_REFUSED)
    return json.dumps(dict(pairs)).encode()


def _check_collection(path):
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA trusted_schema = OFF")
        check_schema(connection)
    finally:
        connection.close()


def verified_copy(source, source_dir, budget):
    """
    Refuses a source the shared checks refuse, and otherwise returns a fresh
    archive holding only the bytes that were read and checked here, so Anki
    never reads the uploaded archive itself.
    """
    fresh_path = os.path.join(source_dir, "verified.apkg")
    with zipfile.ZipFile(source) as archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        check_limits(entries)
        if any(entry.compress_type not in READABLE_COMPRESSION for entry in entries):
            raise RefusedArchive("unsupported compression")
        names = [entry.filename for entry in entries]
        if COMPRESSED_COLLECTION in names:
            raise RefusedArchive("compressed collection")
        if not any(name in COLLECTION_FILES for name in names):
            raise RefusedArchive("no collection")
        if len(names) != len(set(names)):
            raise RefusedArchive("repeated entry")
        with zipfile.ZipFile(fresh_path, "w", zipfile.ZIP_STORED) as fresh:
            for entry in entries:
                if entry.filename in COLLECTION_FILES:
                    checked = os.path.join(source_dir, "collection.sqlite")
                    with open(checked, "wb") as destination:
                        _copy_counted(archive, entry, destination, budget)
                    _check_collection(checked)
                    fresh.write(checked, entry.filename)
                    os.remove(checked)
                elif entry.filename == MEDIA_MAP:
                    stored_names = set(names) - set(COLLECTION_FILES)
                    media_map = _checked_media_map(archive, entry, budget, stored_names)
                    fresh.writestr(MEDIA_MAP, media_map)
                else:
                    with fresh.open(entry.filename, "w") as destination:
                        _copy_counted(archive, entry, destination, budget)
    return fresh_path


def _deck_names(collection):
    return {deck.id: deck.name for deck in collection.decks.all_names_and_ids()}


def _outermost_new_decks(before, after):
    new_names = {name for deck_id, name in after.items() if deck_id not in before}
    outermost = []
    for deck_id, name in after.items():
        if deck_id in before:
            continue
        parent_name = name.rsplit(DECK_SEPARATOR, 1)[0] if DECK_SEPARATOR in name else None
        if parent_name not in new_names:
            outermost.append(deck_id)
    return outermost


def _free_name(collection, wanted):
    candidate = wanted
    number = 2
    while collection.decks.id_for_name(candidate) is not None:
        candidate = f"{wanted} ({number})"
        number += 1
    return candidate


def _place_under_parent(collection, parent, name, before):
    after = _deck_names(collection)
    for deck_id in _outermost_new_decks(before, after):
        deck = collection.decks.get(deck_id)
        if deck["name"] == parent or deck["name"].startswith(parent + DECK_SEPARATOR):
            continue
        target = _free_name(collection, f"{parent}{DECK_SEPARATOR}{deck['name']}")
        collection.decks.rename(deck, target)
    in_default = collection.find_cards(f"did:{DEFAULT_DECK_ID}")
    if in_default:
        target = collection.decks.id(_free_name(collection, f"{parent}{DECK_SEPARATOR}{name}"))
        collection.set_deck(in_default, target)


def merge_source(collection, parent, source, name):
    before = _deck_names(collection)
    log = collection.import_anki_package(
        ImportAnkiPackageRequest(package_path=source, options=IMPORT_OPTIONS)
    ).log
    _place_under_parent(collection, parent, name, before)
    return {
        "notes": len(log.new),
        "duplicates": len(log.duplicate) + len(log.updated) + len(log.conflicting),
    }


def _merge_one(collection, parent, source_and_name, work_dir, budget):
    source, name = source_and_name
    with tempfile.TemporaryDirectory(dir=work_dir) as source_dir:
        try:
            verified = verified_copy(source, source_dir, budget)
        except (RefusedArchive, zipfile.BadZipFile, sqlite3.DatabaseError) as error:
            return {"status": "refused", "reason": str(error)}
        try:
            counts = merge_source(collection, parent, verified, name)
        except Exception as error:  # pylint: disable=broad-except
            return {"status": "refused", "reason": type(error).__name__}
        return {"status": "merged", **counts}


def merge_decks(out_path, parent, sources):
    """sources is a list of (path, name). Returns the per-source results."""
    work_dir = tempfile.mkdtemp(
        prefix="merge-decks-", dir=os.path.dirname(os.path.abspath(out_path))
    )
    results = []
    try:
        destination_dir = os.path.join(work_dir, "destination")
        os.mkdir(destination_dir)
        collection = Collection(os.path.join(destination_dir, "collection.anki2"))
        budget = ByteBudget(MAX_UNPACKED_BYTES)
        try:
            for index, source_and_name in enumerate(sources):
                result = _merge_one(collection, parent, source_and_name, work_dir, budget)
                results.append({"index": index, **result})
            if any(result["status"] == "merged" for result in results):
                collection.export_anki_package(
                    out_path=out_path, options=EXPORT_OPTIONS, limit=None
                )
        finally:
            collection.close()
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
    return results


def _parse_sources(arguments):
    if len(arguments) < 2 or len(arguments) % 2 != 0:
        return None
    return list(zip(arguments[0::2], arguments[1::2]))


def _lower_limit(kind, wanted):
    _, hard = resource.getrlimit(kind)
    limit = wanted if hard == resource.RLIM_INFINITY else min(wanted, hard)
    resource.setrlimit(kind, (limit, limit))


def bound_resources():
    _lower_limit(resource.RLIMIT_FSIZE, MAX_WRITTEN_FILE_BYTES)
    _lower_limit(resource.RLIMIT_AS, MAX_ADDRESS_SPACE_BYTES)


if __name__ == "__main__":
    bound_resources()
    parsed = _parse_sources(sys.argv[3:]) if len(sys.argv) >= 5 else None
    if parsed is None:
        sys.exit(
            "usage: merge_decks.py <out.apkg> <parent> <source.apkg> <name> "
            "[<source.apkg> <name> ...]"
        )
    merged = merge_decks(sys.argv[1], sys.argv[2], parsed)
    for line in merged:
        print(json.dumps(line))
    if not any(result["status"] == "merged" for result in merged):
        sys.exit(NOTHING_MERGED)
