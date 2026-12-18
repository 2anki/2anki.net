import { vi, type Mock } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn(),
}));

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi.fn(async (pdfPath: string, pageNumber: number) => {
    const { writeFileSync } = await import('node:fs');
    const imagePath = `${pdfPath}-page${pageNumber}.png`;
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

vi.mock('../../../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/ClaudeService')
  >('../../../lib/claude/ClaudeService');
  return { ...actual, generateDeckInfo: vi.fn().mockResolvedValue([]) };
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

import { PrepareDeck, prepareDeckInfoOnly } from './PrepareDeck';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from './convertPDFToImages';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { buildTextPdf, type TextPdfPage } from '../../../test/fakes/textPdf';
import { getPageCount as getPageCountImport } from '../../../lib/pdf/getPageCount';
import { convertPage as convertPageImport } from '../../../lib/pdf/convertPage';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import { getAiBudgetStatus as getAiBudgetStatusImport } from '../../../lib/claude/aiSpendGuard';

const getPageCount = getPageCountImport as unknown as Mock;
const convertPage = convertPageImport as unknown as Mock;
const generateDeckInfo = generateDeckInfoImport as unknown as Mock;
const getAiBudgetStatus = getAiBudgetStatusImport as unknown as Mock;

function prose(page: number): string[] {
  return [1, 2, 3, 4, 5, 6].map(
    (line) =>
      `Page ${page} sentence ${line} explains how the cell keeps its energy balance.`
  );
}

const PROSE_HANDOUT: TextPdfPage[] = [
  { lines: prose(1) },
  { lines: prose(2) },
  { lines: prose(3) },
];

const ONE_HEADING_HANDOUT: TextPdfPage[] = [
  { lines: ['Cell Biology Basics', ...prose(1)] },
  { lines: prose(2) },
  { lines: prose(3) },
];

const HEADING_PER_PAGE: TextPdfPage[] = [
  { lines: ['Mitochondria', ...prose(1)] },
  { lines: ['Ribosomes', ...prose(2)] },
];

const SLIDES: TextPdfPage[] = [1, 2, 3, 4].map((slide) => ({
  lines: [`Topic ${slide}`, 'One short point'],
  landscape: true,
  fullPageImage: true,
}));

const SCANNED: TextPdfPage[] = [1, 2, 3].map(() => ({
  lines: [],
  fullPageImage: true,
}));

function settings(overrides: Record<string, string> = {}): CardOption {
  return new CardOption({ ...CardOption.LoadDefaultOptions(), ...overrides });
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('PrepareDeck, a short PDF whose headings give fewer cards than pages', () => {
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
    setupTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function convert(
    pages: TextPdfPage[],
    options: {
      settings?: CardOption;
      noLimits?: boolean;
      cardLimit?: number;
      userId?: number;
    } = {}
  ) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    getPageCount.mockResolvedValue(pages.length);
    const result = await PrepareDeck({
      name: 'handout.pdf',
      files: [{ name: 'handout.pdf', contents: buildTextPdf(pages) }],
      settings: options.settings ?? settings(),
      noLimits: options.noLimits ?? true,
      workspace,
      ...(options.cardLimit == null ? {} : { cardLimit: options.cardLimit }),
      ...(options.userId == null ? {} : { userId: options.userId }),
    });
    const cards = (result?.deck ?? []).flatMap((deck) => deck.cards);
    return {
      result,
      fronts: cards.map((card) => plainText(card.name)),
      backs: cards.map((card) => plainText(card.back)),
      frontsHtml: cards.map((card) => card.name),
    };
  }

  it('makes one card per page for a prose PDF with no headings instead of page images', async () => {
    const { fronts, backs } = await convert(PROSE_HANDOUT);

    expect(fronts).toEqual([
      'handout (page 1)',
      'handout (page 2)',
      'handout (page 3)',
    ]);
    expect(backs[1]).toBe(prose(2).join(' '));
    expect(convertPage).not.toHaveBeenCalled();
  });

  it('makes the page cards for a free or signed-out upload within the page limit', async () => {
    const { fronts } = await convert(PROSE_HANDOUT, { noLimits: false });

    expect(fronts).toEqual([
      'handout (page 1)',
      'handout (page 2)',
      'handout (page 3)',
    ]);
    expect(convertPage).not.toHaveBeenCalled();
  });

  it('splits a heading whose text runs over three pages into one card per page', async () => {
    const { fronts, backs } = await convert(ONE_HEADING_HANDOUT);

    expect(fronts).toEqual([
      'Cell Biology Basics',
      'Cell Biology Basics (page 2)',
      'Cell Biology Basics (page 3)',
    ]);
    expect(backs).toEqual([
      prose(1).join(' '),
      prose(2).join(' '),
      prose(3).join(' '),
    ]);
  });

  it('keeps the heading cards when there is at least one per page', async () => {
    const { fronts, backs } = await convert(HEADING_PER_PAGE);

    expect(fronts).toEqual(['Mitochondria', 'Ribosomes']);
    expect(backs).toEqual([prose(1).join(' '), prose(2).join(' ')]);
  });

  it('leaves a slide PDF with little text on page-image pairs', async () => {
    const { fronts, frontsHtml } = await convert(SLIDES);

    expect(convertPage).toHaveBeenCalledTimes(4);
    expect(fronts).toEqual(['', '']);
    expect(frontsHtml.every((front) => front.includes('<img'))).toBe(true);
  });

  it('leaves a scanned PDF with no text on page-image pairs', async () => {
    const { fronts, frontsHtml } = await convert(SCANNED);

    expect(convertPage).toHaveBeenCalledTimes(3);
    expect(fronts).toEqual(['', '']);
    expect(frontsHtml.every((front) => front.includes('<img'))).toBe(true);
  });

  it('holds back the cards past a free user’s remaining allowance', async () => {
    const { result, fronts } = await convert(ONE_HEADING_HANDOUT, {
      noLimits: false,
      cardLimit: 1,
      userId: 7,
    });

    expect(fronts).toEqual(['Cell Biology Basics']);
    expect(result?.cardsHeldBack).toBe(2);
  });

  it('still refuses a free prose PDF over the page limit instead of making text cards', async () => {
    const pages = Array.from({ length: 101 }, (_, page) => ({
      lines: prose(page + 1),
    }));

    await expect(convert(pages, { noLimits: false })).rejects.toThrow(
      PDF_EXCEEDS_MAX_PAGE_LIMIT
    );
  });

  it('splits by page with the extract-text option too', async () => {
    const { fronts } = await convert(ONE_HEADING_HANDOUT, {
      settings: settings({ 'pdf-extract-text': 'true' }),
    });

    expect(fronts).toEqual([
      'Cell Biology Basics',
      'Cell Biology Basics (page 2)',
      'Cell Biology Basics (page 3)',
    ]);
  });

  it('keeps page images for a prose PDF under the extract-text option', async () => {
    const { frontsHtml } = await convert(PROSE_HANDOUT, {
      settings: settings({ 'pdf-extract-text': 'true' }),
    });

    expect(convertPage).toHaveBeenCalledTimes(3);
    expect(frontsHtml.every((front) => front.includes('<img'))).toBe(true);
  });

  it('keeps page images when the page-pairs option is on', async () => {
    const { frontsHtml } = await convert(ONE_HEADING_HANDOUT, {
      settings: settings({ 'pdf-page-pairs': 'true' }),
    });

    expect(convertPage).toHaveBeenCalledTimes(3);
    expect(frontsHtml).toHaveLength(2);
    expect(frontsHtml.every((front) => front.includes('<img'))).toBe(true);
  });

  it('splits by page inside a multi-file zip build', async () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    getPageCount.mockResolvedValue(3);
    const result = await prepareDeckInfoOnly(
      {
        name: 'handout.pdf',
        files: [
          { name: 'handout.pdf', contents: buildTextPdf(ONE_HEADING_HANDOUT) },
        ],
        settings: settings(),
        noLimits: true,
        workspace,
      },
      Workspace.subdir(workspace.location),
      workspace
    );

    expect(
      result.deck.flatMap((deck) =>
        deck.cards.map((card) => plainText(card.name))
      )
    ).toEqual([
      'Cell Biology Basics',
      'Cell Biology Basics (page 2)',
      'Cell Biology Basics (page 3)',
    ]);
  });

  describe('with AI cards on', () => {
    const aiSettings = () =>
      settings({ 'claude-ai-flashcards': 'true', 'process-pdfs': 'true' });

    it('sends Claude the heading cards it read before', async () => {
      await convert(ONE_HEADING_HANDOUT, { settings: aiSettings(), userId: 3 });

      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      const html = generateDeckInfo.mock.calls[0][0] as string;
      expect(html.match(/<details>/g)).toHaveLength(1);
      expect(html).not.toContain('(page 2)');
    });

    it('sends Claude the page images of a prose PDF, as before', async () => {
      await convert(PROSE_HANDOUT, { settings: aiSettings(), userId: 3 });

      expect(convertPage).toHaveBeenCalledTimes(3);
      expect(generateDeckInfo).toHaveBeenCalledTimes(1);
      expect(generateDeckInfo.mock.calls[0][0]).not.toContain('(page 1)');
    });

    it('makes the page cards of a prose PDF when AI credits have run out', async () => {
      getAiBudgetStatus.mockResolvedValueOnce({ exhausted: true, balance: 0 });

      const { fronts } = await convert(PROSE_HANDOUT, {
        settings: aiSettings(),
        userId: 3,
      });

      expect(generateDeckInfo).not.toHaveBeenCalled();
      expect(convertPage).not.toHaveBeenCalled();
      expect(fronts).toEqual([
        'handout (page 1)',
        'handout (page 2)',
        'handout (page 3)',
      ]);
    });

    it('builds the page cards when Claude makes no cards from the PDF', async () => {
      const { fronts } = await convert(ONE_HEADING_HANDOUT, {
        settings: aiSettings(),
        userId: 3,
      });

      expect(fronts).toEqual([
        'Cell Biology Basics',
        'Cell Biology Basics (page 2)',
        'Cell Biology Basics (page 3)',
      ]);
    });
  });
});
