import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const builtDecks = vi.hoisted(() => [] as { name: string }[]);
const pdfToolCalls = vi.hoisted(
  () => [] as { tool: string; pdfPath: string; credential?: string }[]
);
const PAGE_PNG = vi.hoisted(() =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
);

vi.mock('../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn(async (pdfPath: string, credential?: string) => {
    const { readFileSync } = await import('node:fs');
    readFileSync(pdfPath);
    pdfToolCalls.push({ tool: 'pdfinfo', pdfPath, credential });
    return 2;
  }),
}));

vi.mock('../../lib/pdf/convertPage', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/pdf/convertPage')>()),
  convertPage: vi.fn(
    async (
      pdfPath: string,
      pageNumber: number,
      _totalPageCount: number,
      credential?: string
    ) => {
      const { writeFileSync } = await import('node:fs');
      pdfToolCalls.push({ tool: 'pdftoppm', pdfPath, credential });
      const imagePath = `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
      writeFileSync(
        imagePath,
        Buffer.concat([PAGE_PNG, Buffer.from(`page ${pageNumber}`)])
      );
      return imagePath;
    }
  ),
}));

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const deckInfo = JSON.parse(
        fs.readFileSync(
          path.join(this.currentDirectory, 'deck_info.json'),
          'utf8'
        )
      ) as { name: string }[];
      builtDecks.push(...deckInfo);
      const apkgPath = path.join(this.currentDirectory, 'deck.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      return apkgPath;
    }
  },
}));

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { RetryPdfWithCredentialUseCase } from './RetryPdfWithCredentialUseCase';
import type { RetryPdfOutcome } from './RetryPdfWithCredentialUseCase';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import getDeckFilename from '../../lib/anki/getDeckFilename';

const LONG_JAPANESE_STEM = '細胞生物学の講義ノート第三回まとめ'
  .repeat(6)
  .slice(0, 100);
const LONG_NAME = `${LONG_JAPANESE_STEM}.pdf`;
const PASSWORD = 'correct horse';
const PDF_BYTES = fs.readFileSync(
  path.join(__dirname, '../../test/fixtures/pdf-plain-text.pdf')
);

describe('retrying a locked PDF whose file name is over 255 bytes', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    delete process.env.SKIP_CREATE_DECK;
  });

  afterAll(() => {
    if (skipCreateDeck != null) process.env.SKIP_CREATE_DECK = skipCreateDeck;
  });

  beforeEach(() => {
    builtDecks.length = 0;
    pdfToolCalls.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  async function retry(): Promise<RetryPdfOutcome> {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return new RetryPdfWithCredentialUseCase().execute(
      PDF_BYTES,
      LONG_NAME,
      PASSWORD,
      true,
      new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'pdf-page-pairs': 'true',
      }),
      workspace
    );
  }

  it('uses a name that is over 255 bytes', () => {
    expect(Buffer.byteLength(LONG_NAME, 'utf8')).toBeGreaterThan(255);
  });

  it('converts into an apkg', async () => {
    const result = await retry();

    expect(result).toMatchObject({ apkg: Buffer.from('apkg') });
  });

  it('names the deck and package from the full original name', async () => {
    const result = await retry();
    const documentName = path.basename(LONG_NAME, '.pdf');

    expect(builtDecks.map((deck) => deck.name)).toEqual([documentName]);
    expect(result).toMatchObject({ name: getDeckFilename(documentName) });
  });

  it('hands the PDF tools file names that fit in 255 bytes', async () => {
    await retry();
    const names = pdfToolCalls.map(({ pdfPath }) => path.basename(pdfPath));

    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(Buffer.byteLength(name, 'utf8')).toBeLessThanOrEqual(255);
    }
  });

  it('passes the password to both PDF tools', async () => {
    await retry();

    expect(pdfToolCalls.map(({ tool }) => tool)).toEqual(
      expect.arrayContaining(['pdfinfo', 'pdftoppm'])
    );
    expect(pdfToolCalls.map(({ credential }) => credential)).toEqual(
      pdfToolCalls.map(() => PASSWORD)
    );
  });
});
