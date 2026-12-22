import Database from 'better-sqlite3';
import { strToU8, zipSync } from 'fflate';

const BASIC_MODELS = {
  '1': {
    id: 1,
    name: 'Basic',
    type: 0,
    css: '.card { font-family: arial; }',
    flds: [
      { name: 'Front', ord: 0 },
      { name: 'Back', ord: 1 },
    ],
    tmpls: [
      {
        name: 'Card 1',
        ord: 0,
        qfmt: '{{Front}}',
        afmt: '{{FrontSide}}<hr>{{Back}}',
      },
    ],
  },
};

export interface LegacyCollectionOptions {
  fields?: string | null;
  notesWithoutNoteType?: number;
  modelsText?: string;
  decksText?: string;
}

export function buildLegacyCollection(
  models: Record<string, unknown> = BASIC_MODELS,
  options: LegacyCollectionOptions = {}
): Buffer {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE col (
      id INTEGER PRIMARY KEY,
      crt INTEGER DEFAULT 0,
      mod INTEGER DEFAULT 0,
      scm INTEGER DEFAULT 0,
      ver INTEGER DEFAULT 0,
      dty INTEGER DEFAULT 0,
      usn INTEGER DEFAULT 0,
      ls INTEGER DEFAULT 0,
      conf TEXT DEFAULT '{}',
      models TEXT,
      decks TEXT,
      dconf TEXT DEFAULT '{}',
      tags TEXT DEFAULT '{}'
    );
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY,
      guid TEXT,
      mid INTEGER,
      mod INTEGER,
      usn INTEGER,
      tags TEXT,
      flds TEXT,
      sfld TEXT,
      csum INTEGER,
      flags INTEGER,
      data TEXT
    );
    CREATE TABLE cards (
      id INTEGER PRIMARY KEY,
      nid INTEGER,
      did INTEGER,
      ord INTEGER,
      mod INTEGER,
      usn INTEGER,
      type INTEGER,
      queue INTEGER,
      due INTEGER,
      ivl INTEGER,
      factor INTEGER,
      reps INTEGER,
      lapses INTEGER,
      left INTEGER,
      odue INTEGER,
      odid INTEGER,
      flags INTEGER,
      data TEXT
    );
  `);

  const decks = {
    '2': { id: 2, name: 'Demo' },
  };
  db.prepare('INSERT INTO col (id, models, decks) VALUES (1, ?, ?)').run(
    options.modelsText ?? JSON.stringify(models),
    options.decksText ?? JSON.stringify(decks)
  );
  db.prepare(
    "INSERT INTO notes (id, guid, mid, tags, flds, sfld) VALUES (10, 'g', 1, ' ', ?, 'hello')"
  ).run(options.fields === undefined ? 'hello\x1fworld' : options.fields);
  for (let index = 0; index < (options.notesWithoutNoteType ?? 0); index += 1) {
    db.prepare(
      "INSERT INTO notes (id, guid, mid, tags, flds, sfld) VALUES (?, ?, 999, ' ', 'orphan\x1fnote', 'orphan')"
    ).run(20 + index, `orphan-${index}`);
  }
  db.prepare(
    'INSERT INTO cards (id, nid, did, ord) VALUES (100, 10, 2, 0)'
  ).run();

  const buf = db.serialize();
  db.close();
  return Buffer.from(buf);
}

export function buildLegacyApkg(
  models: Record<string, unknown> = BASIC_MODELS,
  options: LegacyCollectionOptions = {}
): Buffer {
  return Buffer.from(
    zipSync({
      'collection.anki2': new Uint8Array(
        buildLegacyCollection(models, options)
      ),
      media: strToU8('{}'),
    })
  );
}
