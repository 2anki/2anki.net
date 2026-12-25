import { vi, type Mock } from 'vitest';
import path from 'path';
import {
  writeFile as writeFileModule,
  mkdir as mkdirModule,
} from 'fs/promises';
import {
  convertPDFToImages,
  renderPdfPageImages,
  PDF_EXCEEDS_MAX_PAGE_LIMIT,
} from './convertPDFToImages';
import CardOption from '../../../lib/parser/Settings/CardOption';
import { getPageCount as getPageCountModule } from '../../../lib/pdf/getPageCount';
import { convertPage as convertPageModule } from '../../../lib/pdf/convertPage';

vi.mock('fs/promises', () => ({
  __esModule: true,
  writeFile: vi.fn().mockResolvedValue(undefined),
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn().mockResolvedValue(2),
}));

function pageImageName(pdfPath: string, pageNumber: number): string {
  return `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
}

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi
    .fn()
    .mockImplementation((pdfPath: string, pageNumber: number) =>
      Promise.resolve(`${pdfPath}-page${pageNumber}-${pageNumber}.png`)
    ),
}));

const writeFile = writeFileModule as unknown as Mock;
const mkdir = mkdirModule as unknown as Mock;
const getPageCount = getPageCountModule as unknown as Mock;
const convertPage = convertPageModule as unknown as Mock;

function makeSettings(overrides: Record<string, string> = {}): CardOption {
  return new CardOption({ ...CardOption.LoadDefaultOptions(), ...overrides });
}

const WORKSPACE_LOCATION = '/tmp/race-workspace';

function makeWorkspace(location = WORKSPACE_LOCATION) {
  return { location } as never;
}

describe('convertPDFToImages — concurrent-run isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('gives two concurrent calls with the same name distinct pdf write paths', async () => {
    const workspace = makeWorkspace();

    await Promise.all([
      convertPDFToImages({
        name: 'anatomy.pdf',
        workspace,
        noLimits: true,
        contents: Buffer.from('%PDF-1.4 a'),
        settings: makeSettings(),
      }),
      convertPDFToImages({
        name: 'anatomy.pdf',
        workspace,
        noLimits: true,
        contents: Buffer.from('%PDF-1.4 b'),
        settings: makeSettings(),
      }),
    ]);

    const writePaths = (writeFile as Mock).mock.calls.map(
      (call) => call[0] as string
    );
    expect(writePaths).toHaveLength(2);
    expect(writePaths[0]).not.toEqual(writePaths[1]);

    const pageCountPaths = (getPageCount as Mock).mock.calls.map(
      (call) => call[0] as string
    );
    expect(pageCountPaths).toHaveLength(2);
    expect(pageCountPaths[0]).not.toEqual(pageCountPaths[1]);

    for (const writtenPath of writePaths) {
      expect(path.dirname(writtenPath)).not.toEqual(WORKSPACE_LOCATION);
      expect(path.dirname(writtenPath).startsWith(WORKSPACE_LOCATION)).toBe(
        true
      );
    }
  });

  it('reads and renders a locked PDF with its password', async () => {
    await convertPDFToImages({
      name: 'notes.pdf',
      workspace: makeWorkspace(),
      noLimits: true,
      contents: Buffer.from('%PDF-1.4'),
      settings: makeSettings(),
      credential: 's3cret',
    });

    expect(getPageCount).toHaveBeenCalledWith(expect.any(String), 's3cret');
    expect(convertPage.mock.calls.map((call) => call[3])).toEqual([
      's3cret',
      's3cret',
    ]);
  });

  it('creates a unique subdirectory inside the workspace for each call', async () => {
    const workspace = makeWorkspace();

    await convertPDFToImages({
      name: 'notes.pdf',
      workspace,
      noLimits: true,
      contents: Buffer.from('%PDF-1.4'),
      settings: makeSettings(),
    });

    const mkdirCalls = (mkdir as Mock).mock.calls;
    expect(mkdirCalls).toHaveLength(1);
    const createdDir = mkdirCalls[0][0] as string;
    expect(path.dirname(createdDir)).toEqual(WORKSPACE_LOCATION);
    expect(path.basename(createdDir).startsWith('pdf-')).toBe(true);
  });

  it('emits img src paths resolvable from the workspace location', async () => {
    const workspace = makeWorkspace();

    const html = await convertPDFToImages({
      name: 'notes.pdf',
      workspace,
      noLimits: true,
      contents: Buffer.from('%PDF-1.4'),
      settings: makeSettings(),
    });

    const srcMatches = [...html.matchAll(/<img src="([^"]+)"/g)].map(
      (m) => m[1]
    );
    expect(srcMatches.length).toBeGreaterThan(0);
    const pageImagePath = (convertPage as Mock).mock.results[0]
      .value as Promise<string>;
    const resolvedPageImage = await pageImagePath;
    for (const src of srcMatches) {
      expect(src.includes('..')).toBe(false);
      const resolved = path.resolve(WORKSPACE_LOCATION, src);
      expect(resolved.startsWith(WORKSPACE_LOCATION)).toBe(true);
    }
    expect(path.resolve(WORKSPACE_LOCATION, srcMatches[0])).toEqual(
      resolvedPageImage
    );
  });
});

describe('convertPDFToImages — free page limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPageCount.mockResolvedValueOnce(101);
  });

  it('refuses a PDF over 100 pages without a plan before rendering a page', async () => {
    await expect(
      convertPDFToImages({
        name: 'scans.pdf',
        workspace: makeWorkspace(),
        noLimits: false,
        contents: Buffer.from('%PDF-1.4'),
        settings: makeSettings(),
      })
    ).rejects.toThrow(PDF_EXCEEDS_MAX_PAGE_LIMIT);
    expect(convertPage).not.toHaveBeenCalled();
  });

  it('renders every page of a PDF over 100 pages for a paying account', async () => {
    await convertPDFToImages({
      name: 'scans.pdf',
      workspace: makeWorkspace(),
      noLimits: true,
      contents: Buffer.from('%PDF-1.4'),
      settings: makeSettings(),
    });
    expect(convertPage).toHaveBeenCalledTimes(101);
  });
});

describe('renderPdfPageImages — bounded pdftoppm concurrency', () => {
  const PAGE_COUNT = 50;
  const MAX_CONCURRENT_RENDERS = 4;

  function nextTurn(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  function trackRenders(failingPage?: { page: number; error: Error }) {
    const renders = { inFlight: 0, maxInFlight: 0, started: 0 };
    convertPage.mockImplementation(
      async (pdfPath: string, pageNumber: number) => {
        renders.inFlight += 1;
        renders.started += 1;
        renders.maxInFlight = Math.max(renders.maxInFlight, renders.inFlight);
        const turnsUntilDone = (PAGE_COUNT - pageNumber) % 3;
        for (let turn = 0; turn <= turnsUntilDone; turn += 1) {
          await nextTurn();
        }
        renders.inFlight -= 1;
        if (failingPage?.page === pageNumber) {
          throw failingPage.error;
        }
        return pageImageName(pdfPath, pageNumber);
      }
    );
    return renders;
  }

  function renderFiftyPages() {
    return renderPdfPageImages({
      name: 'scans.pdf',
      workspace: makeWorkspace(),
      noLimits: true,
      contents: Buffer.from('%PDF-1.4'),
      settings: makeSettings(),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    getPageCount.mockResolvedValueOnce(PAGE_COUNT);
  });

  afterEach(() => {
    convertPage.mockImplementation((pdfPath: string, pageNumber: number) =>
      Promise.resolve(pageImageName(pdfPath, pageNumber))
    );
  });

  it('runs at most four pdftoppm renders at a time for a 50-page PDF', async () => {
    const renders = trackRenders();

    await renderFiftyPages();

    expect(renders.started).toBe(PAGE_COUNT);
    expect(renders.maxInFlight).toBeGreaterThanOrEqual(1);
    expect(renders.maxInFlight).toBeLessThanOrEqual(MAX_CONCURRENT_RENDERS);
  });

  it('returns the page images in page order when pages finish out of order', async () => {
    trackRenders();

    const { imagePaths } = await renderFiftyPages();

    const pdfPath = convertPage.mock.calls[0][0] as string;
    expect(imagePaths).toEqual(
      Array.from({ length: PAGE_COUNT }, (_, i) =>
        pageImageName(pdfPath, i + 1)
      )
    );
  });

  it('rejects with the render error only after in-flight renders settle, and starts no more', async () => {
    const renderError = new Error('pdftoppm failed on page 3');
    const renders = trackRenders({ page: 3, error: renderError });

    const outcome = await renderFiftyPages().then(
      () => ({ rejected: false, error: undefined, inFlight: renders.inFlight }),
      (error: unknown) => ({
        rejected: true,
        error,
        inFlight: renders.inFlight,
      })
    );
    const startedAtRejection = renders.started;
    for (let turn = 0; turn < 10; turn += 1) {
      await nextTurn();
    }

    expect(outcome).toEqual({
      rejected: true,
      error: renderError,
      inFlight: 0,
    });
    expect(renders.started).toBe(startedAtRejection);
    expect(renders.started).toBeLessThan(PAGE_COUNT);
  });
});
