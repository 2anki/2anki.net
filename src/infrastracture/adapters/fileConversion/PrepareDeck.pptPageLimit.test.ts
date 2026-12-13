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

vi.mock('./ConvertPPTToPDF', () => ({
  convertPPTToPDF: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n')),
}));

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from './convertPDFToImages';
import { convertPage as convertPageImport } from '../../../lib/pdf/convertPage';
import CardOption from '../../../lib/parser/Settings/CardOption';
import type Workspace from '../../../lib/parser/WorkSpace';

const convertPage = convertPageImport as unknown as Mock;

describe('PrepareDeck, a slide deck over the free page limit', () => {
  let location: string;

  beforeEach(() => {
    vi.clearAllMocks();
    location = fs.mkdtempSync(path.join(os.tmpdir(), 'ppt-page-limit-'));
  });

  afterEach(() => {
    fs.rmSync(location, { recursive: true, force: true });
  });

  it('refuses a free upload with the page limit reason before any slide renders', async () => {
    const conversion = PrepareDeck({
      name: 'slides.ppt',
      files: [{ name: 'slides.ppt', contents: Buffer.from('binary ppt') }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'process-pdfs': 'true',
      }),
      noLimits: false,
      workspace: { location } as Workspace,
    });

    await expect(conversion).rejects.toThrow(PDF_EXCEEDS_MAX_PAGE_LIMIT);
    expect(convertPage).not.toHaveBeenCalled();
  });
});
