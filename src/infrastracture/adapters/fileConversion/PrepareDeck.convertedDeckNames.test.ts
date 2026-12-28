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
        nodeFs.copyFileSync(
          nodePath.join(this.currentDirectory, 'deck_info.json'),
          apkgPath
        );
        return nodeFs.realpathSync(apkgPath);
      }

      async runBatch(
        entries: { input: string; output: string }[]
      ): Promise<string[]> {
        return entries.map((entry) => {
          nodeFs.copyFileSync(entry.input, entry.output);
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

vi.mock('./convertImageToHTML', () => ({
  convertImageToHTML: vi
    .fn()
    .mockResolvedValue(
      '<html><body><ul class="toggle"><li><details><summary>Which bone?</summary><p>Femur</p></details></li></ul></body></html>'
    ),
}));

vi.mock('../../../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/ClaudeService')
  >('../../../lib/claude/ClaudeService');
  return { ...actual, generateDeckInfo: vi.fn() };
});

vi.mock('../../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/aiSpendGuard')
  >('../../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

import { PrepareDeck } from './PrepareDeck';
import { generateDeckInfo } from '../../../lib/claude/ClaudeService';
import { guidFor } from '../../../lib/anki/guid';
import { uploadIdentityKey } from '../../../lib/anki/uploadCardIdentity';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { wordLayouts } from '../../../test/fakes/wordQuestionAnswerDocx';
import { getPackagesFromZip } from '../../../usecases/uploads/getPackagesFromZip';

const FIXTURES = path.join(__dirname, '../../../test/fixtures');
const docx = () => wordLayouts.questionThenAnswerParagraphs();
const textPdf = () =>
  fs.readFileSync(path.join(FIXTURES, 'pdf-plain-text.pdf'));
const xlsx = () => fs.readFileSync(path.join(__dirname, '___mock/sim.xlsx'));
const slides = () => Buffer.from('slides');
const textSlides = () =>
  Buffer.from(
    zipSync({
      'ppt/slides/slide1.xml': strToU8(
        '<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Mitosis</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Prophase</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'
      ),
    })
  );
const photo = () => Buffer.from('photo');
const notionPage = (title: string) =>
  Buffer.from(
    `<html><head><title>${title}</title></head><body><ul class="toggle"><li><details><summary>What divides?</summary><p>The nucleus</p></details></li></ul></body></html>`
  );

interface BuiltDeck {
  name: string;
  guidDeckName?: string;
  cards: unknown[];
}

const workspaces: Workspace[] = [];
const environment = { ...process.env };

function newWorkspace(): Workspace {
  const workspace = new Workspace(true, 'fs');
  workspaces.push(workspace);
  return workspace;
}

function cardOptions(options: Record<string, string> = {}): CardOption {
  return new CardOption({ ...CardOption.LoadDefaultOptions(), ...options });
}

async function convert(
  name: string,
  contents: Buffer,
  options: Record<string, string> = {},
  siblingNames?: string[]
) {
  const result = await PrepareDeck({
    name,
    files: [{ name, contents }],
    settings: cardOptions(options),
    noLimits: true,
    workspace: newWorkspace(),
    siblingNames,
  });
  return {
    packageName: result?.name,
    deckName: result?.deck[0]?.name,
    guidDeckName: result?.deck[0]?.guidDeckName,
  };
}

async function convertZip(files: Record<string, Buffer>) {
  const entries = Object.fromEntries(
    Object.entries(files).map(([name, contents]) => [
      name,
      new Uint8Array(contents),
    ])
  );
  const { packages } = await getPackagesFromZip(
    Buffer.from(zipSync(entries)),
    true,
    cardOptions(),
    newWorkspace()
  );
  const decks = packages.map((pkg) => {
    const [deck] = JSON.parse(
      fs.readFileSync(pkg.apkgPath as string, 'utf8')
    ) as BuiltDeck[];
    return { packageName: pkg.name, cardCount: pkg.cardCount, deck };
  });
  return decks.sort((a, b) => a.packageName.localeCompare(b.packageName));
}

beforeEach(() => {
  setupTests();
  delete process.env.SKIP_CREATE_DECK;
});

afterEach(() => {
  process.env = { ...environment };
  for (const used of workspaces.splice(0)) {
    fs.rmSync(used.location, { recursive: true, force: true });
  }
});

describe('names of decks made from files we convert ourselves', () => {
  it('names a Word upload after the document in Anki and in the download', async () => {
    expect(await convert('Biology notes.docx', docx())).toEqual({
      deckName: 'Biology notes',
      packageName: 'Biology notes.apkg',
      guidDeckName: 'Biology notes.docx.html',
    });
  });

  it.each([
    ['notes.DOCX', docx, {}, 'notes.DOCX.html'],
    ['notes.docm', docx, {}, 'notes.docm.html'],
    ['notes.xlsx', xlsx, {}, 'notes.xlsx'],
    ['notes.pptx', slides, {}, 'notes.pdf'],
    ['notes.ppt', slides, {}, 'notes.pdf'],
    ['notes.pptx', textSlides, {}, 'notes.pdf'],
    ['notes.pptx', textSlides, { 'process-pdfs': 'false' }, 'notes.pptx'],
    [
      'notes.png',
      photo,
      { 'image-quiz-html-to-anki': 'true' },
      'notes.png.html',
    ],
    ['notes.pdf', textPdf, { 'pdf-page-pairs': 'true' }, 'notes.pdf'],
  ])(
    'drops the file ending from %s and keeps the old name for card identity',
    async (name, contents, options, guidDeckName) => {
      expect(await convert(name, contents(), options)).toEqual({
        deckName: 'notes',
        packageName: 'notes.apkg',
        guidDeckName,
      });
    }
  );

  it('gives a signed-in spreadsheet guids that do not involve the deck name', async () => {
    const owner = 7788;
    const result = await PrepareDeck({
      name: 'notes.xlsx',
      files: [{ name: 'notes.xlsx', contents: xlsx() }],
      settings: cardOptions(),
      noLimits: true,
      workspace: newWorkspace(),
      uploadIdentity: { owner, ledger: {} },
    });
    const deck = result?.deck[0];
    const cards = deck?.cards ?? [];

    expect(deck?.name).toBe('notes');
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.map((card) => card.guid)).toEqual(
      cards.map((card) => guidFor(owner, uploadIdentityKey(card)))
    );
  });

  it('leaves a text PDF, already named without its ending, as it was', async () => {
    expect(await convert('notes.pdf', textPdf())).toEqual({
      deckName: 'notes',
      packageName: 'notes.apkg',
      guidDeckName: undefined,
    });
  });

  it.each([
    ['Chapter 1.2 Heart.docx', 'Chapter 1.2 Heart'],
    ['v2.0 notes.docx', 'v2.0 notes'],
    ['notes.v2.docx', 'notes.v2'],
    ['Reading notes.pdf.docx', 'Reading notes.pdf'],
    ['.docx', '.docx'],
  ])('names %s "%s"', async (name, deckName) => {
    expect((await convert(name, docx())).deckName).toBe(deckName);
  });

  it('applies the number-removal option to both names', async () => {
    expect(
      await convert('3. Heart.docx', docx(), {
        'remove-deck-name-numbering': 'true',
      })
    ).toMatchObject({ deckName: 'Heart', guidDeckName: 'Heart.docx.html' });
  });

  it('keeps a deck name the user typed', async () => {
    expect(
      await convert('notes.docx', docx(), { deckName: 'notes.docx.html' })
    ).toMatchObject({ deckName: 'notes.docx.html', guidDeckName: undefined });
  });

  it('keeps the name of an HTML file the user uploaded', async () => {
    const page = Buffer.from(
      '<html><body><p>Frontal bone forms the forehead</p></body></html>'
    );
    expect(await convert('notes.docx.html', page)).toMatchObject({
      deckName: 'notes.docx.html',
      guidDeckName: undefined,
    });
  });

  it('keeps a title the document chose, even one with a file ending', async () => {
    expect(await convert('page.html', notionPage('Budget.xlsx'))).toMatchObject(
      { deckName: 'Budget.xlsx', guidDeckName: undefined }
    );
  });

  it('names the package of a several-deck AI answer without the ending', async () => {
    const aiDeck = (name: string) => ({
      name,
      image: '',
      style: null,
      id: 1,
      settings: {},
      cards: [{ name: 'Q', back: 'A', tags: [], media: [], number: 0 }],
    });
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      aiDeck('Biology notes::Cells'),
      aiDeck('Biology notes::Tissue'),
    ] as unknown as Awaited<ReturnType<typeof generateDeckInfo>>);
    expect(
      (
        await convert('Biology notes.docx', docx(), {
          'claude-ai-flashcards': 'true',
        })
      ).packageName
    ).toBe('Biology notes.apkg');
  });
});

describe('files of one upload that share a name', () => {
  it.each([
    ['notes.docx', ['notes.pdf'], 'notes.docx'],
    ['notes.docx', ['NOTES.xlsx'], 'notes.docx'],
    [
      'notes.docx',
      ['notes 1a118169ada841a99a9aaccc7eaa6775.html'],
      'notes.docx',
    ],
    ['notes.docx', ['notes'], 'notes.docx'],
    ['week1/notes.docx', ['week2/notes.docx'], 'week1/notes'],
    ['notes.docx', ['other.pdf'], 'notes'],
  ])('names %s next to %j "%s"', async (name, siblings, deckName) => {
    expect((await convert(name, docx(), {}, siblings)).deckName).toBe(deckName);
  });

  it('names slides and a PDF of one name after their own files', async () => {
    const pictures = { 'pdf-page-pairs': 'true' };
    const pptx = await convert('notes.pptx', slides(), {}, ['notes.pdf']);
    const pdf = await convert('notes.pdf', textPdf(), pictures, ['notes.pptx']);
    expect([pptx.deckName, pdf.deckName]).toEqual(['notes.pptx', 'notes.pdf']);
    expect(pptx.guidDeckName).toBe('notes.pdf');
  });

  it.each([
    ['one deck per slot', '8'],
    ['decks built in one batch', '1'],
  ])('keeps every deck and card of a zip, %s', async (_label, workers) => {
    process.env.MAX_PYTHON_WORKERS = workers;
    process.env.CONVERSION_WORKERS = '1';
    const alone = await convertZip({ 'notes.docx': docx() });
    const decks = await convertZip({
      'notes.docx': docx(),
      'notes.pdf': textPdf(),
      'notes.xlsx': xlsx(),
    });
    expect(decks.map((built) => built.deck.name).sort()).toEqual([
      'notes',
      'notes.docx',
      'notes.xlsx',
    ]);
    expect(decks.every((b) => b.deck.cards.length === b.cardCount)).toBe(true);
    const word = decks.find((built) => built.deck.name === 'notes.docx');
    expect(word?.cardCount).toBe(alone[0].cardCount);
    expect(word?.deck.guidDeckName).toBe(alone[0].deck.guidDeckName);
    expect(alone[0].deck.name).toBe('notes');
  });
});
