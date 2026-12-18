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

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { buildTextPdf, type TextPdfPage } from '../../../test/fakes/textPdf';
import { getPageCount as getPageCountImport } from '../../../lib/pdf/getPageCount';
import { convertPage as convertPageImport } from '../../../lib/pdf/convertPage';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';

const getPageCount = getPageCountImport as unknown as Mock;
const convertPage = convertPageImport as unknown as Mock;
const generateDeckInfo = generateDeckInfoImport as unknown as Mock;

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

function aiSettings(): CardOption {
  return new CardOption({
    ...CardOption.LoadDefaultOptions(),
    'claude-ai-flashcards': 'true',
    'process-pdfs': 'true',
  });
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('PrepareDeck, a prose PDF from a free user with AI cards on', () => {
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

  async function convert(aiGift?: 'only') {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    getPageCount.mockResolvedValue(PROSE_HANDOUT.length);
    const result = await PrepareDeck({
      name: 'handout.pdf',
      files: [{ name: 'handout.pdf', contents: buildTextPdf(PROSE_HANDOUT) }],
      settings: aiSettings(),
      noLimits: false,
      workspace,
      userId: 3,
      ...(aiGift == null ? {} : { aiGift }),
    });
    const cards = (result?.deck ?? []).flatMap((deck) => deck.cards);
    return cards.map((card) => plainText(card.name));
  }

  it('sends Claude the page images when the upload is paid with credits', async () => {
    await convert('only');

    expect(convertPage).toHaveBeenCalledTimes(3);
    expect(generateDeckInfo).toHaveBeenCalledTimes(1);
  });

  it('makes the page cards when the user has no credits to pay for AI', async () => {
    const fronts = await convert();

    expect(generateDeckInfo).not.toHaveBeenCalled();
    expect(convertPage).not.toHaveBeenCalled();
    expect(fronts).toEqual([
      'handout (page 1)',
      'handout (page 2)',
      'handout (page 3)',
    ]);
  });
});
