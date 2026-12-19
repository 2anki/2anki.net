import { vi } from 'vitest';
import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';

const SLIDE_PNG = vi.hoisted(() =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
);

vi.mock('./ConvertPPTToPDF', () => ({
  convertPPTToPDF: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 slides')),
}));

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn().mockResolvedValue(1),
}));

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi.fn(async (pdfPath: string, pageNumber: number) => {
    const { writeFileSync } = await import('node:fs');
    const imagePath = `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
    writeFileSync(imagePath, SLIDE_PNG);
    return imagePath;
  }),
}));

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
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
    takeCreditPaidStop: vi.fn().mockReturnValue(null),
  };
});

import { PrepareDeck } from './PrepareDeck';
import { convertPPTToPDF } from './ConvertPPTToPDF';
import { generateDeckInfo } from '../../../lib/claude/ClaudeService';
import path from 'node:path';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { File } from '../../../lib/zip/zip';

const NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const lecture = Buffer.from(
  zipSync({
    'ppt/slides/slide1.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NAMESPACES}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Mitosis</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    ),
  })
);

const notionPage =
  '<html><head><title>Cells</title></head><body><div class="page-body"><ul id="c1" class="toggle"><li><details><summary>What divides?</summary><p>The cell</p></details></li></ul></div></body></html>';

function diskBackedFile(name: string, bytes: Buffer) {
  const reads = { count: 0 };
  const file: File = { name, size: bytes.length };
  Object.defineProperty(file, 'contents', {
    enumerable: true,
    get() {
      reads.count++;
      return Buffer.from(bytes);
    },
  });
  return { file, reads };
}

describe('PrepareDeck — reads of a spilled zip entry', () => {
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

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  const newWorkspace = () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return workspace;
  };

  it('never reads an attachment that no converter or card uses', async () => {
    const attachment = diskBackedFile(
      'Cells/handout.bin',
      Buffer.from('attachment bytes')
    );

    const result = await PrepareDeck({
      name: 'Cells.html',
      files: [{ name: 'Cells.html', contents: notionPage }, attachment.file],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      noLimits: true,
      workspace: newWorkspace(),
    });

    expect(result?.deck?.[0].cards.map((card) => card.name)).toEqual([
      "<div class='toggle'>What divides?</div>",
    ]);
    expect(attachment.reads.count).toBe(0);
  });

  it('reads a spilled .pptx once and hands the same bytes to both converters', async () => {
    const slides = diskBackedFile('lecture.pptx', lecture);

    const result = await PrepareDeck({
      name: 'lecture.pptx',
      files: [slides.file],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      noLimits: true,
      workspace: newWorkspace(),
    });

    expect(slides.reads.count).toBe(1);
    expect(vi.mocked(convertPPTToPDF).mock.calls[0][1]).toEqual(lecture);
    expect(result?.deck?.[0].cards).toHaveLength(1);
  });

  it('reads a spilled image once when the AI branch copies it into the workspace', async () => {
    const figure = diskBackedFile('Cells/figure.png', SLIDE_PNG);
    vi.mocked(generateDeckInfo).mockResolvedValueOnce([
      {
        name: 'Cells',
        image: '',
        style: null,
        id: 1,
        settings: {},
        cards: [
          {
            name: 'What divides?',
            back: 'The cell',
            tags: [],
            cloze: false,
            number: 0,
            enableInput: false,
            answer: '',
            media: [],
          },
        ],
      },
    ] as unknown as Awaited<ReturnType<typeof generateDeckInfo>>);
    const workspace = newWorkspace();

    await PrepareDeck({
      name: 'Cells.html',
      files: [{ name: 'Cells.html', contents: notionPage }, figure.file],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'claude-ai-flashcards': 'true',
      }),
      noLimits: true,
      workspace,
    });

    expect(generateDeckInfo).toHaveBeenCalledTimes(1);
    expect(
      fs.readFileSync(path.join(workspace.location, 'Cells/figure.png'))
    ).toEqual(SLIDE_PNG);
    expect(figure.reads.count).toBe(1);
  });
});
