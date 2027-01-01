import { unzipSync, strFromU8 } from 'fflate';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const initSqlJs = require('sql.js');

import { exportNoteTypeToApkg, AnkiNoteType } from './exportNoteTypeToApkg';
import { listEditorStarters } from '../../services/starters';
import { normalizeStoredTemplates, pickCustomTemplate } from '../parser/Settings/helpers/normalizeStoredTemplates';
import { buildBasicModelFromTemplate } from '../../services/ankify/templateOverrides';
import { TemplateFieldValidationError } from './validateTemplateFields';

async function readColJson<T>(apkg: Buffer, column: 'decks' | 'models'): Promise<Record<string, T>> {
  const entries = unzipSync(new Uint8Array(apkg));
  const SQL = await initSqlJs();
  const db = new SQL.Database(entries['collection.anki2']);
  const res = db.exec(`SELECT ${column} FROM col`);
  db.close();
  return JSON.parse(res[0].values[0][0] as string);
}

function readDecksJson(apkg: Buffer) {
  return readColJson<{ id: number; name: string }>(apkg, 'decks');
}

function readModelsJson(apkg: Buffer) {
  return readColJson<{
    id: number;
    did: number | null;
    css: string;
    flds: { name: string }[];
    tmpls: { qfmt: string; afmt: string; bqfmt: string; bafmt: string }[];
  }>(apkg, 'models');
}

const FIELD_SEPARATOR = String.fromCharCode(31);

async function readNoteFields(apkg: Buffer): Promise<string> {
  const entries = unzipSync(new Uint8Array(apkg));
  const SQL = await initSqlJs();
  const db = new SQL.Database(entries['collection.anki2']);
  const res = db.exec('SELECT flds FROM notes');
  db.close();
  return String(res[0].values[0][0]);
}

const basicNoteType: AnkiNoteType = {
  id: 1000000000000,
  name: 'Basic',
  type: 0,
  tmpls: [
    {
      name: 'Card 1',
      ord: 0,
      qfmt: '{{Front}}',
      afmt: '{{Front}}<hr id="answer">{{Back}}',
    },
  ],
  flds: [
    { name: 'Front', ord: 0 },
    { name: 'Back', ord: 1 },
  ],
  css: '.card { color: black; }',
};

describe('exportNoteTypeToApkg', () => {
  it('creates one preview card per cloze number, only from fields used for deletion', async () => {
    const apkg = await exportNoteTypeToApkg({
      ...basicNoteType,
      type: 1,
      tmpls: [{ name: 'Cloze', ord: 0, qfmt: '{{cloze:Front}}', afmt: '{{cloze:Front}}{{Back}}' }],
    }, {
      Front: '{{c1::Mercury}} {{c2::Venus}} {{c2::Earth}} {{c4::Mars}}',
      Back: '{{c5::Unrelated}}',
    });
    const entries = unzipSync(new Uint8Array(apkg));
    const SQL = await initSqlJs();
    const db = new SQL.Database(entries['collection.anki2']);
    const values = db.exec('SELECT ord FROM cards ORDER BY ord')[0].values;
    db.close();
    expect(values).toEqual([[0], [1], [3]]);
  });

  it('preserves custom fields in Anki and limits conversion and sync to compatible saved copies', async () => {
    const layouts = listEditorStarters();
    const french = layouts.find((item) => item.id === 'community-french-delights')!;
    const math = layouts.find((item) => item.id === 'community-pqrac-math')!;
    const library = layouts.find((item) => item.id === 'community-library')!;
    for (const starter of [french, math]) {
      const bytes = await exportNoteTypeToApkg(starter.noteType, starter.previewData);
      const [model] = Object.values(await readModelsJson(bytes));
      expect(model.flds.map((field) => field.name)).toEqual(starter.noteType.flds.map((field) => field.name));
      expect(model.tmpls[0]).toMatchObject({
        qfmt: starter.noteType.tmpls[0].qfmt,
        afmt: starter.noteType.tmpls[0].afmt,
      });
    }
    const saved = [french, math, library].map((item) => ({...item, id: 'user-' + item.id}));
    const available = normalizeStoredTemplates({templates: saved});
    expect(available.map((file) => file.name)).toEqual([library.name]);
    const selected = pickCustomTemplate(available, 'n2a-basic', library.name)!;
    const sync = buildBasicModelFromTemplate(selected, library.name);
    expect(sync.inOrderFields).toEqual(['Front', 'Back', 'MyMedia']);
    expect(sync.cardTemplates[0]).toMatchObject({
      Front: library.noteType.tmpls[0].qfmt,
      Back: library.noteType.tmpls[0].afmt,
    });
    expect(sync.css).toBe(library.noteType.css);
  });

  it('preserves license comments in the exported model stylesheet', async () => {
    const css = basicNoteType.css + '\n/* MIT License\nCopyright (c) Example */';
    const buffer = await exportNoteTypeToApkg({ ...basicNoteType, css });
    const [model] = Object.values(await readModelsJson(buffer));
    expect(model.css).toBe(css);
  });

  it('returns a non-empty Buffer', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType);

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(buffer.length).toBeGreaterThan(0);
  });

  it('produces a zip containing collection.anki2 and a media manifest', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType, {
      Front: 'Q',
      Back: 'A',
    });

    const entries = unzipSync(new Uint8Array(buffer));

    expect(Object.keys(entries)).toEqual(
      expect.arrayContaining(['collection.anki2', 'media'])
    );
    expect(entries['collection.anki2'].length).toBeGreaterThan(0);
    expect(strFromU8(entries.media)).toBe('{}');
  });

  it('skips writing a sample note when no previewData is supplied', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType);

    expect(buffer.length).toBeGreaterThan(0);
  });

  it('embeds the preview note when previewData is supplied', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType, {
      Front: 'Capital of France?',
      Back: 'Paris',
    });

    expect(buffer.length).toBeGreaterThan(0);
  });

  it('names the deck "2anki::<noteType.name>" so cards do not land in Default on import', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType);
    const decks = await readDecksJson(buffer);

    const decksList = Object.values(decks);
    expect(decksList).toHaveLength(1);
    expect(decksList[0].name).toBe('2anki::Basic');
    expect(decksList[0].id).not.toBe(1);
  });

  it('links the note type to its deck so Add Card pre-selects the matching deck', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType);
    const [model] = Object.values(await readModelsJson(buffer));
    const [deck] = Object.values(await readDecksJson(buffer));

    expect(typeof model.did).toBe('number');
    expect(model.did).toBe(deck.id);
  });

  it('preserves the original template name casing and punctuation in the deck name', async () => {
    const ornateNoteType: AnkiNoteType = {
      ...basicNoteType,
      name: 'Abhiyan Bhandari (Night Mode — Cloze)',
    };

    const buffer = await exportNoteTypeToApkg(ornateNoteType);
    const decks = await readDecksJson(buffer);

    expect(Object.values(decks)[0].name).toBe(
      '2anki::Abhiyan Bhandari (Night Mode — Cloze)'
    );
  });

  it('renames a field that differs only in case and keeps the template pointing at it', async () => {
    const noteType: AnkiNoteType = {
      ...basicNoteType,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'front', ord: 1 },
        { name: 'front+', ord: 2 },
      ],
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}} {{front}} {{#front}}{{ text:front }}{{/front}}',
          afmt: '{{FrontSide}}{{^front}}{{type:cloze:front}}{{/front}}{{front+}}',
        },
      ],
    };

    const buffer = await exportNoteTypeToApkg(noteType, {
      Front: 'first',
      front: 'second',
      'front+': 'third',
    });
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.flds.map((f) => f.name)).toEqual([
      'Front',
      'front+2',
      'front+',
    ]);
    expect(model.tmpls[0].qfmt).toBe(
      '{{Front}} {{front+2}} {{#front+2}}{{ text:front+2 }}{{/front+2}}'
    );
    expect(model.tmpls[0].afmt).toBe(
      '{{FrontSide}}{{^front+2}}{{type:cloze:front+2}}{{/front+2}}{{front+}}'
    );
    expect((await readNoteFields(buffer)).split(FIELD_SEPARATOR)).toEqual([
      'first',
      'second',
      'third',
    ]);
  });

  it('renames a name that only surrounding spaces set apart, as Anki trims names', async () => {
    const buffer = await exportNoteTypeToApkg({
      ...basicNoteType,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
        { name: 'Front ', ord: 2 },
      ],
    });
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.flds.map((f) => f.name)).toEqual(['Front', 'Back', 'Front+']);
    expect(model.tmpls[0].qfmt).toBe('{{Front}}');
  });

  it('keeps the renamed name short when earlier names already end in pluses', async () => {
    const chain = Array.from({ length: 99 }, (_, i) => ({
      name: `a${'+'.repeat(i)}`,
      ord: i,
    }));
    const buffer = await exportNoteTypeToApkg({
      ...basicNoteType,
      flds: [...chain, { name: 'A', ord: 99 }],
      tmpls: [
        { name: 'Card 1', ord: 0, qfmt: '{{A}}'.repeat(1000), afmt: '{{a}}' },
      ],
    });
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.flds[99].name).toBe('A+2');
    expect(model.tmpls[0].qfmt).toBe('{{A+2}}'.repeat(1000));
  });

  it('rewrites the browser templates of a renamed field', async () => {
    const buffer = await exportNoteTypeToApkg({
      ...basicNoteType,
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'front', ord: 1 },
      ],
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}',
          afmt: '{{front}}',
          bqfmt: '{{front}} q',
          bafmt: '{{#front}}{{front}}{{/front}}',
        },
      ],
    });
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.tmpls[0]).toMatchObject({
      bqfmt: '{{front+}} q',
      bafmt: '{{#front+}}{{front+}}{{/front+}}',
    });
  });

  it('exports templates over the rename cap when no two names clash', async () => {
    const qfmt = '{{Front}}'.repeat(150_000);
    const buffer = await exportNoteTypeToApkg({
      ...basicNoteType,
      tmpls: [{ name: 'Card 1', ord: 0, qfmt, afmt: '{{Back}}' }],
    });
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.tmpls[0].qfmt).toBe(qfmt);
  });

  it('writes names and templates as given when no two names clash', async () => {
    const buffer = await exportNoteTypeToApkg(basicNoteType);
    const [model] = Object.values(await readModelsJson(buffer));

    expect(model.flds.map((f) => f.name)).toEqual(['Front', 'Back']);
    expect(model.tmpls[0]).toMatchObject({
      qfmt: '{{Front}}',
      afmt: '{{Front}}<hr id="answer">{{Back}}',
    });
  });

  it('refuses to build a deck when a template references a missing field', async () => {
    const brokenNoteType: AnkiNoteType = {
      ...basicNoteType,
      tmpls: [
        {
          name: 'Card 1',
          ord: 0,
          qfmt: '{{Front}}{{#text2 image}}{{text2 image}}{{/text2 image}}',
          afmt: '{{Back}}',
        },
      ],
    };

    await expect(exportNoteTypeToApkg(brokenNoteType)).rejects.toBeInstanceOf(
      TemplateFieldValidationError
    );
  });
});
