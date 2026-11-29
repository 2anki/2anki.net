import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/anki/CardGenerator', async () => {
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}
      async run(): Promise<string> {
        const apkgPath = nodePath.join(this.currentDirectory, 'deck.apkg');
        nodeFs.writeFileSync(apkgPath, 'apkg');
        return nodeFs.realpathSync(apkgPath);
      }

      async runBatch(
        entries: { input: string; output: string }[]
      ): Promise<string[]> {
        return entries.map((entry) => {
          nodeFs.writeFileSync(entry.output, 'apkg');
          return entry.output;
        });
      }
    },
  };
});

vi.mock('./ConvertPPTToPDF', () => ({
  convertPPTToPDF: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 slides')),
}));

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn().mockResolvedValue(2),
}));

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi.fn(async (pdfPath: string, pageNumber: number) => {
    const { writeFileSync } = await import('node:fs');
    const imagePath = `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
    writeFileSync(
      imagePath,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      )
    );
    return imagePath;
  }),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { wordLayouts } from '../../../test/fakes/wordQuestionAnswerDocx';
import { getPackagesFromZip } from '../../../usecases/uploads/getPackagesFromZip';

const SLIDE_NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function slideXml(title: string, body: string): Uint8Array {
  const shape = (placeholder: string, text: string) =>
    `<p:sp><p:nvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${SLIDE_NAMESPACES}><p:cSld><p:spTree>${shape('<p:ph type="title"/>', title)}${shape('<p:ph idx="1"/>', body)}</p:spTree></p:cSld></p:sld>`
  );
}

function lecture(): Buffer {
  return Buffer.from(
    zipSync({
      'ppt/slides/slide1.xml': slideXml('Mitosis', 'Prophase'),
      'ppt/slides/slide2.xml': slideXml('Meiosis', 'Gametes'),
    })
  );
}

function notesZip(): Buffer {
  return Buffer.from(
    zipSync({
      'Nested Toggles.html': new Uint8Array(fixture('Nested Toggles.html')),
      'simple-deck.md': new Uint8Array(fixture('simple-deck.md')),
      'terms.csv': strToU8(
        'front,back\nMitosis,Cell division\nMeiosis,Gametes\n'
      ),
    })
  );
}

const FIXTURES = path.join(__dirname, '../../../test/fixtures');

function fixture(name: string): Buffer {
  return fs.readFileSync(path.join(FIXTURES, name));
}

const FAMILIES: readonly (readonly [string, string, () => Buffer])[] = [
  [
    'a Notion HTML export',
    'Nested Toggles.html',
    () => fixture('Nested Toggles.html'),
  ],
  [
    'a Notion export with cloze',
    'Some Cloze Deletions 1a118169ada841a99a9aaccc7eaa6775.html',
    () => fixture('Some Cloze Deletions 1a118169ada841a99a9aaccc7eaa6775.html'),
  ],
  ['Markdown', 'simple-deck.md', () => fixture('simple-deck.md')],
  [
    'Markdown with nested bullets',
    'notion-nested-bullets.md',
    () => fixture('notion-nested-bullets.md'),
  ],
  [
    'plain text',
    'notes.txt',
    () =>
      Buffer.from(
        'Frontal bone - forms the forehead\nBiceps - flexes the elbow\nPhrenic nerve - supplies the diaphragm\n'
      ),
  ],
  [
    'CSV',
    'notes.csv',
    () =>
      Buffer.from(
        'front,back\nFrontal bone,Forms the forehead\nBiceps,Flexes the elbow\nLonely line,\n'
      ),
  ],
  [
    'plain HTML lines',
    'notes.html',
    () =>
      Buffer.from(
        '<html><body><p>Frontal bone forms the forehead</p><p>Biceps flexes the elbow</p></body></html>'
      ),
  ],
  [
    'a Word file the automatic pass pairs',
    'pairs.docx',
    () => wordLayouts.questionThenAnswerParagraphs(),
  ],
  [
    'a Word file with lettered options',
    'options.docx',
    () => wordLayouts.letteredOptions(),
  ],
  [
    'an xlsx spreadsheet',
    'sim.xlsx',
    () => fs.readFileSync(path.join(__dirname, '___mock/sim.xlsx')),
  ],
  [
    'a TSV',
    'notes.tsv',
    () =>
      Buffer.from(
        'front\tback\nFrontal bone\tForms the forehead\nBiceps\tFlexes the elbow\n'
      ),
  ],
  ['a text PDF', 'pdf-plain-text.pdf', () => fixture('pdf-plain-text.pdf')],
  ['a PowerPoint with slide text', 'lecture.pptx', lecture],
];

describe('PrepareDeck: inputs that never ask how a Word file is written', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => setupTests());

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  it.each(FAMILIES)(
    'builds %s exactly as the snapshot recorded on main',
    async (_label, name, contents) => {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      const result = await PrepareDeck({
        name,
        files: [{ name, contents: contents() }],
        settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
        noLimits: true,
        workspace,
      });
      expect({
        name: result?.name,
        cardCount: result?.cardCount,
        mcqCount: result?.mcqCount,
        emptyBackCount: result?.emptyBackCount,
        blankBackCount: result?.blankBackCount,
        cardsHeldBack: result?.cardsHeldBack,
        warning: result?.warning,
        decks: (result?.deck ?? []).map((deck) => ({
          name: deck.name,
          cards: deck.cards.map((card) => [card.name, card.back, card.cloze]),
        })),
      }).toMatchSnapshot();
    }
  );

  it('builds a zip of several files exactly as the snapshot recorded on main', async () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const { packages } = await getPackagesFromZip(
      notesZip(),
      true,
      new CardOption({ ...CardOption.LoadDefaultOptions() }),
      workspace
    );
    expect({
      packages: packages
        .map((pkg) => ({
          name: pkg.name,
          cardCount: pkg.cardCount,
          emptyBackCount: pkg.emptyBackCount,
          blankBackCount: pkg.blankBackCount,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }).toMatchSnapshot();
  });
});
