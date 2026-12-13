import { vi, type Mock } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn().mockResolvedValue(101),
}));

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi.fn(),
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

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from './convertPDFToImages';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import { convertPage as convertPageImport } from '../../../lib/pdf/convertPage';
import CardOption from '../../../lib/parser/Settings/CardOption';
import type Workspace from '../../../lib/parser/WorkSpace';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;
const convertPage = convertPageImport as unknown as Mock;

// A PDF with no text on its page, like a scanned handout, so it can only
// convert as page images, which is where the free page limit applies.
function scannedPdf(): Buffer {
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj${object}endobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}

describe('PrepareDeck, a PDF over the free page limit with Claude on', () => {
  let location: string;

  beforeEach(() => {
    vi.clearAllMocks();
    location = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-page-limit-'));
  });

  afterEach(() => {
    fs.rmSync(location, { recursive: true, force: true });
  });

  it.each([
    ['the free gift', { aiGift: 'only' as const }],
    ['bought credits', { boughtCredits: true }],
  ])(
    'refuses with the page limit before Claude runs, so %s pay nothing',
    async (_paidWith, funding) => {
      const conversion = PrepareDeck({
        name: 'lecture.pdf',
        files: [{ name: 'lecture.pdf', contents: scannedPdf() }],
        settings: new CardOption({
          ...CardOption.LoadDefaultOptions(),
          'claude-ai-flashcards': 'true',
          'process-pdfs': 'true',
        }),
        noLimits: false,
        workspace: { location } as Workspace,
        userId: 9,
        ...funding,
      });

      await expect(conversion).rejects.toThrow(PDF_EXCEEDS_MAX_PAGE_LIMIT);
      expect(convertPage).not.toHaveBeenCalled();
      expect(generateDeckInfo).not.toHaveBeenCalled();
    }
  );
});
