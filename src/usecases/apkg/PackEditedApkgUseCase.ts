import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { createZipArchive } from '../../lib/archiver/createZipArchive';
import {
  ApkgArchive,
  extractApkg,
} from '../../services/ApkgPreviewService/extractApkg';
import { clozeCardOrdinals } from '../../services/ApkgPreviewService/clozeCardOrdinals';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import { resolveEditableFields } from '../../services/ApkgPreviewService/resolveEditableFields';
import {
  Card,
  NormalizedCollection,
} from '../../services/ApkgPreviewService/types';

const zstdCompress = promisify(zlib.zstdCompress);

const NEW_FORMAT_COLLECTION = 'collection.anki21b';

export interface FieldEdit {
  index: number;
  value: string;
}

export interface CardEdit {
  cardId: number;
  fields?: FieldEdit[];
  deleted?: boolean;
}

export interface PackEditedApkgInput {
  sourceBytes: Buffer;
  filename: string;
  edits: CardEdit[];
}

export interface EditCounts {
  notesUpdated: number;
  cardsDeleted: number;
  editsRefused: number;
  notesRemoved: number;
  emptyClozeCardsRemoved: number;
}

export interface PackEditedApkgOutput extends EditCounts {
  buffer: Buffer;
  filename: string;
  collectionName: string;
}

const FIELD_SEPARATOR = '\x1f';
const NUL = '\0';
const CHANGED_LOCALLY_USN = -1;
const CLOZE_NOTE_TYPE = 1;

export function hasFieldBreakingCharacter(value: string): boolean {
  return value.includes(FIELD_SEPARATOR) || value.includes(NUL);
}

function newerThanStored(storedMod: number, editedAtSecs: number): number {
  return Math.max(editedAtSecs, storedMod + 1);
}

function writeTempFile(buffer: Buffer, suffix: string): string {
  const p = path.join(os.tmpdir(), `apkg-edit-${crypto.randomUUID()}${suffix}`);
  fs.writeFileSync(p, buffer);
  return p;
}

function editableFieldIndices(
  collection: NormalizedCollection,
  card: Card
): Set<number> {
  const note = collection.notes.get(card.nid);
  const noteType = note ? collection.noteTypes.get(note.mid) : undefined;
  if (noteType == null) return new Set();
  const { front, back } = resolveEditableFields(noteType, card.ord);
  return new Set(
    [front, back].flatMap((side) => (side ? [side.fieldIndex] : []))
  );
}

function isClozeNote(
  collection: NormalizedCollection,
  noteId: number
): boolean {
  const note = collection.notes.get(noteId);
  const noteType = note ? collection.noteTypes.get(note.mid) : undefined;
  return noteType?.type === CLOZE_NOTE_TYPE;
}

function removeEmptiedClozeCards(
  db: Database.Database,
  collection: NormalizedCollection,
  writtenFields: Map<number, string>
): number {
  const readCards = db.prepare(
    'SELECT id, ord FROM cards WHERE nid = ? ORDER BY ord, id'
  );
  const remove = db.prepare('DELETE FROM cards WHERE id = ?');
  let removed = 0;
  for (const [noteId, flds] of writtenFields) {
    if (isClozeNote(collection, noteId)) {
      const asked = clozeCardOrdinals(flds.split(FIELD_SEPARATOR));
      const cards = readCards.all(noteId) as Array<{ id: number; ord: number }>;
      const emptied = cards.filter((card) => !asked.has(card.ord));
      const removable =
        emptied.length === cards.length ? emptied.slice(1) : emptied;
      for (const card of removable) {
        removed += remove.run(card.id).changes;
      }
    }
  }
  return removed;
}

function applyEdits(
  db: Database.Database,
  collection: NormalizedCollection,
  edits: CardEdit[],
  editedAtSecs: number
): EditCounts {
  const cardsById = new Map(collection.cards.map((card) => [card.id, card]));
  const counts: EditCounts = {
    notesUpdated: 0,
    cardsDeleted: 0,
    editsRefused: 0,
    notesRemoved: 0,
    emptyClozeCardsRemoved: 0,
  };
  const deletedIds = new Set(
    edits
      .filter((edit) => edit.deleted && cardsById.has(edit.cardId))
      .map((edit) => edit.cardId)
  );
  const storedFields = new Map<number, string>();
  const editedFields = new Map<number, string>();
  const readFields = db.prepare('SELECT flds FROM notes WHERE id = ?');

  for (const edit of edits) {
    const card = cardsById.get(edit.cardId);
    if (card == null) {
      counts.editsRefused += 1;
    } else if (!deletedIds.has(card.id)) {
      const allowed = editableFieldIndices(collection, card);
      const current =
        editedFields.get(card.nid) ??
        (readFields.get(card.nid) as { flds: string } | undefined)?.flds;
      if (current != null && edit.fields != null) {
        if (!storedFields.has(card.nid)) storedFields.set(card.nid, current);
        const fields = current.split(FIELD_SEPARATOR);
        for (const field of edit.fields) {
          if (
            allowed.has(field.index) &&
            field.index < fields.length &&
            !hasFieldBreakingCharacter(field.value)
          ) {
            fields[field.index] = field.value;
          } else {
            counts.editsRefused += 1;
          }
        }
        editedFields.set(card.nid, fields.join(FIELD_SEPARATOR));
      }
    }
  }

  const readStoredMod = db.prepare('SELECT mod FROM notes WHERE id = ?');
  const writeNote = db.prepare(
    'UPDATE notes SET flds = ?, mod = ?, usn = ? WHERE id = ?'
  );
  const writtenFields = new Map<number, string>();
  for (const [noteId, flds] of editedFields) {
    if (flds !== storedFields.get(noteId)) {
      writtenFields.set(noteId, flds);
      const { mod } = readStoredMod.get(noteId) as { mod: number };
      writeNote.run(
        flds,
        newerThanStored(mod, editedAtSecs),
        CHANGED_LOCALLY_USN,
        noteId
      );
      counts.notesUpdated += 1;
    }
  }
  const remove = db.prepare('DELETE FROM cards WHERE id = ?');
  for (const cardId of deletedIds) {
    counts.cardsDeleted += remove.run(cardId).changes;
  }
  counts.emptyClozeCardsRemoved = removeEmptiedClozeCards(
    db,
    collection,
    writtenFields
  );
  const removeNoteLeftWithoutCards = db.prepare(
    'DELETE FROM notes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM cards WHERE nid = notes.id)'
  );
  const notesOfDeletedCards = new Set(
    [...deletedIds].flatMap((cardId) => {
      const card = cardsById.get(cardId);
      return card ? [card.nid] : [];
    })
  );
  for (const noteId of notesOfDeletedCards) {
    counts.notesRemoved += removeNoteLeftWithoutCards.run(noteId).changes;
  }
  return counts;
}

function buildEditedSqlite(
  collectionBuffer: Buffer,
  edits: CardEdit[],
  editedAtSecs: number
): { sqlite: Buffer; counts: EditCounts } {
  const collection = parseCollection(collectionBuffer);
  const tempPath = writeTempFile(collectionBuffer, '.sqlite');
  try {
    const db = new Database(tempPath);
    let counts: EditCounts;
    try {
      counts = db.transaction(() =>
        applyEdits(db, collection, edits, editedAtSecs)
      )();
    } finally {
      db.close();
    }
    return { sqlite: fs.readFileSync(tempPath), counts };
  } finally {
    fs.unlinkSync(tempPath);
  }
}

async function buildEntries(
  archive: ApkgArchive,
  editedCollection: Buffer
): Promise<Map<string, Buffer>> {
  const entries = new Map<string, Buffer>();
  if (archive.collectionName === NEW_FORMAT_COLLECTION) {
    for (const [name, stored] of archive.passthroughEntries) {
      entries.set(name, stored);
    }
    entries.set(NEW_FORMAT_COLLECTION, await zstdCompress(editedCollection));
    entries.set(
      'media',
      archive.mediaManifestRaw ?? (await zstdCompress(Buffer.alloc(0)))
    );
  } else {
    entries.set(archive.collectionName, editedCollection);
    entries.set('media', archive.mediaManifestRaw ?? Buffer.from('{}'));
  }
  for (const [name, data] of archive.mediaEntries) {
    entries.set(name, data);
  }
  return entries;
}

async function packApkg(entries: Map<string, Buffer>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = createZipArchive({ store: true });
    const chunks: Buffer[] = [];

    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);
    archive.on('warning', (err: Error) => {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') reject(err);
    });

    for (const [name, data] of entries) {
      archive.append(data, { name });
    }

    archive.finalize().catch(reject);
  });
}

export default class PackEditedApkgUseCase {
  constructor(private readonly nowMs: () => number = Date.now) {}

  async execute(input: PackEditedApkgInput): Promise<PackEditedApkgOutput> {
    const { sourceBytes, filename, edits } = input;
    const archive = await extractApkg(sourceBytes);

    const edited = buildEditedSqlite(
      archive.collectionBuffer,
      edits,
      Math.floor(this.nowMs() / 1000)
    );

    const apkgBuffer = await packApkg(
      await buildEntries(archive, edited.sqlite)
    );

    const baseName = filename.replace(/\.apkg$/i, '');
    return {
      buffer: apkgBuffer,
      filename: `${baseName}-edited.apkg`,
      collectionName: archive.collectionName,
      ...edited.counts,
    };
  }
}
