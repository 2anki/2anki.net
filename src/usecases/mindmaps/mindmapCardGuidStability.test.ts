import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MindmapData } from './MindmapData';
import { mindmapToClozeNotes } from './mindmapToClozeNotes';
import { mindmapToNotes } from './mindmapToNotes';
import { buildMindmapDeckInfo } from './buildMindmapDeckInfo';
import Note from '../../lib/parser/Note';
import { convertAnkiAppExportToApkg } from '../uploads/ConvertAnkiAppExportUseCase';

function imageMap(label: string, filename: string): MindmapData {
  return {
    nodes: [
      {
        id: '1',
        label,
        image: {
          url: `/api/mindmaps/images/42/map-1/${filename}`,
          width: 10,
          height: 10,
        },
      },
      { id: '2', label: 'Aorta' },
    ],
    edges: [{ source: '1', target: '2' }],
  };
}

describe('basic card ids across the attribute escaping change', () => {
  it('keys the note id on the front decks exported before escaping produced', () => {
    const [note] = mindmapToNotes(imageMap("Tom's & co", 'heart.png'), {
      'heart.png': 'heart.png',
    });

    expect(note.name).toContain('alt="Tom&#39;s &amp; co"');
    expect(note.guidFront).toBe(
      `<img src="heart.png" alt="Tom's & co" style="max-width:100%;height:auto;"><br>Tom's &amp; co`
    );
  });

  it('sets no guidFront when escaping leaves the front unchanged', () => {
    const [note] = mindmapToNotes(imageMap('Heart', 'heart.png'), {
      'heart.png': 'heart.png',
    });

    expect(note.guidFront).toBeUndefined();
  });
});

describe('cloze card ids across the attribute escaping change', () => {
  it('keys the note id on the front decks exported before escaping produced', () => {
    const label = "Tom's & co";
    const [note] = mindmapToClozeNotes(imageMap(label, 'heart.png'), {
      'heart.png': 'heart.png',
    });

    expect(note.name).toContain('alt="Tom&#39;s &amp; co"');
    expect(note.guidFront).toBe(
      note.name.replace('alt="Tom&#39;s &amp; co"', () => `alt="${label}"`)
    );
  });

  it('keys a quoted filename on its raw src as before', () => {
    const [note] = mindmapToClozeNotes(imageMap('Heart', `a"b.png`), {
      'a"b.png': 'a"b.png',
    });

    expect(note.guidFront).toBe(
      note.name.replace('src="a&quot;b.png"', () => 'src="a"b.png"')
    );
  });

  it('sets no guidFront when escaping leaves the front unchanged', () => {
    const [note] = mindmapToClozeNotes(imageMap('Heart', 'heart.png'), {
      'heart.png': 'heart.png',
    });

    expect(note.guidFront).toBeUndefined();
  });
});

describe('buildMindmapDeckInfo card identity fields', () => {
  it('passes guidFront and frontEscaped through to the card', () => {
    const note = new Note('A &amp; B', 'back');
    note.frontEscaped = true;
    note.guidFront = 'A & B';

    const [deck] = buildMindmapDeckInfo('Deck', [note]);

    expect(deck.cards[0]).toMatchObject({
      name: 'A &amp; B',
      frontEscaped: true,
      guidFront: 'A & B',
    });
  });
});

describe('AnkiApp export upload card identity', () => {
  let outputDir: string;

  beforeEach(() => {
    process.env.SKIP_CREATE_DECK = 'true';
    outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankiapp-guid-test-'));
  });

  afterEach(() => {
    delete process.env.SKIP_CREATE_DECK;
    fs.rmSync(outputDir, { recursive: true, force: true });
  });

  it('serialises cards with neither frontEscaped nor guidFront', async () => {
    const xml =
      '<deck name="D"><cards><card><field name="F">Tom &amp; co</field><field name="B">b</field></card></cards></deck>';

    await convertAnkiAppExportToApkg('d.xml', Buffer.from(xml), outputDir, {
      isFree: false,
    });

    const payload = JSON.parse(
      fs.readFileSync(path.join(outputDir, 'deck_info.json'), 'utf-8')
    );
    expect(payload[0].cards[0]).not.toHaveProperty('frontEscaped');
    expect(payload[0].cards[0]).not.toHaveProperty('guidFront');
  });
});
