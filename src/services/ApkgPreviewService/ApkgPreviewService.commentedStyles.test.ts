import Database from 'better-sqlite3';
import * as cheerio from 'cheerio';
import JSZip from 'jszip';

import ApkgPreviewService from './ApkgPreviewService';

const FRONT = '<div class="q" style="color: navy /* brand */">{{Front}}</div>';
const BACK = '{{FrontSide}}<hr id="answer">{{Back}}';

function buildCommentedStyleApkg(): Promise<Buffer> {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE col (id INTEGER PRIMARY KEY, models TEXT, decks TEXT);
    CREATE TABLE notes (
      id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, tags TEXT, flds TEXT
    );
    CREATE TABLE cards (
      id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER
    );
  `);
  const models = {
    '1': {
      id: 1,
      name: 'Commented Basic',
      type: 0,
      css: '.card { font-family: serif; }',
      flds: [
        { name: 'Front', ord: 0 },
        { name: 'Back', ord: 1 },
      ],
      tmpls: [{ name: 'Card 1', ord: 0, qfmt: FRONT, afmt: BACK }],
    },
  };
  db.prepare('INSERT INTO col (id, models, decks) VALUES (1, ?, ?)').run(
    JSON.stringify(models),
    JSON.stringify({ '2': { id: 2, name: 'Styles' } })
  );
  const fields = [
    '<span class="kept" style="font-weight: bold; /* emphasis */">Mitosis</span>',
    '<span class="split" style="width: expr/**/ession(x)">Four phases</span>',
  ];
  db.prepare(
    "INSERT INTO notes (id, guid, mid, tags, flds) VALUES (10, 'g', 1, '', ?)"
  ).run(fields.join('\x1f'));
  db.prepare('INSERT INTO cards VALUES (100, 10, 2, 0)').run();

  const zip = new JSZip();
  zip.file('collection.anki2', Buffer.from(db.serialize()));
  db.close();
  zip.file('media', JSON.stringify({}));
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('ApkgPreviewService — styles that carry CSS comments', () => {
  it.each([
    ['preview, review and MCP preview', {}],
    ['print', { print: true }],
  ])(
    'keeps commented styles and drops a split expression in %s',
    async (_surface, options) => {
      const service = new ApkgPreviewService();
      const parsed = await service.parse(
        `commented-styles-${JSON.stringify(options)}`,
        await buildCommentedStyleApkg()
      );
      const [card] = service.getCardsPage(
        parsed,
        0,
        10,
        '',
        null,
        options
      ).cards;
      const back = cheerio.load(card.back, null, false);

      expect(back('.q').attr('style')).toBe('color:navy');
      expect(back('.kept').attr('style')).toBe('font-weight:bold');
      expect(back('.split').attr('style')).toBeUndefined();
      expect(back('.split').text()).toBe('Four phases');
    }
  );
});
