import { buildPdfFallbackChoiceSentinel } from '../../lib/pdf/pdfFallbackChoice';
import { vi, type Mock } from 'vitest';
import * as nodeFsModule from 'node:fs';
import { setupTests } from '../../test/configure-jest';
import { getPackagesFromZip } from './getPackagesFromZip';
import { convertAnkiAppDecksFromZip } from './convertAnkiAppDecksFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { EmptyDeckError } from '../jobs/EmptyDeckError';

vi.mock('node:fs', { spy: true });
vi.mock('../../infrastracture/adapters/fileConversion/PrepareDeck');
vi.mock('../../lib/zip/zip');
vi.mock('./convertAnkiAppDecksFromZip', { spy: true });
vi.mock('../../lib/anki/CardGenerator');
vi.mock('../../lib/parser/WorkSpace');

import {
  PrepareDeck,
  prepareDeckInfoOnly,
} from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardGenerator from '../../lib/anki/CardGenerator';
import { ZipHandler } from '../../lib/zip/zip';
import { WordDocumentTooLongError } from '../../infrastracture/adapters/fileConversion/wordDocumentTooLong';
import {
  HtmlNestedTooDeeplyError,
  HtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';

const mockPrepareDeck = PrepareDeck as unknown as Mock;
const mockPrepareDeckInfoOnly = prepareDeckInfoOnly as unknown as Mock;
const mockCardGeneratorClass = CardGenerator as unknown as Mock;
const mockZipHandlerClass = ZipHandler as unknown as Mock;

const FAKE_WORKSPACE_LOCATION = '/fake/workspace';

beforeEach(() => {
  setupTests();
  vi.clearAllMocks();

  (Workspace as unknown as Record<string, Mock>).subdir = vi
    .fn()
    .mockReturnValue({ location: `${FAKE_WORKSPACE_LOCATION}/sub` });

  mockCardGeneratorClass.mockImplementation(function () {
    return {
      runBatch: vi.fn().mockResolvedValue([]),
    };
  });
});

describe('getPackagesFromZip — batch concurrency', () => {
  it('returns all packages when batch mode resolves correctly', async () => {
    const fileCount = 8;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(fileCount);
  });

  it('adds the partly recovered note to a recovered AnkiApp export', async () => {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(['deck.xml']),
        files: [{ name: 'deck.xml', contents: '<deck></deck>' }],
        recoveredBrokenArchive: true,
      };
    });
    vi.mocked(convertAnkiAppDecksFromZip).mockResolvedValueOnce({
      packages: [],
      warnings: [],
    });

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({}),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

    expect(result.warnings).toEqual(['zip-partly-recovered']);
  });

  function mockRecoverableZip(fileNames: string[], recovered: boolean) {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
        recoveredBrokenArchive: recovered,
      };
    });
    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });
    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );
  }

  function convertZip(paying: boolean, settings: CardOption) {
    return getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      paying,
      settings,
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );
  }

  it.each([
    ['a recovered broken zip gets', true, ['zip-partly-recovered']],
    ['any other zip does not get', false, []],
  ])('%s the partly recovered note', async (_label, recovered, expected) => {
    mockRecoverableZip(['a.html'], recovered);

    const result = await convertZip(false, new CardOption({}));

    expect(result.warnings ?? []).toEqual(expected);
  });

  it('adds the partly recovered note to a zip split across batches', async () => {
    const manyFiles = Array.from({ length: 200 }, (_, i) => `deck${i}.html`);
    mockRecoverableZip(manyFiles, true);

    const result = await convertZip(false, new CardOption({}));

    expect(result.packages.length).toBeGreaterThan(1);
    expect(result.warnings).toContain('zip-partly-recovered');
  });

  it('sends a gift-only zip to Claude cards with the gift, still unpaid', async () => {
    mockRecoverableZip(['a.html'], false);
    mockPrepareDeck.mockResolvedValueOnce(null);

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({ 'claude-ai-flashcards': 'true' }),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace,
      undefined,
      9,
      { aiGift: 'only' }
    );

    expect(mockPrepareDeck).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'a.html',
        noLimits: false,
        userId: 9,
        aiGift: 'only',
      })
    );
  });

  it('adds the partly recovered note to an AI conversion of a zip', async () => {
    mockRecoverableZip(['a.html'], true);
    mockPrepareDeck.mockResolvedValueOnce(null);

    const result = await convertZip(
      true,
      new CardOption({ 'claude-ai-flashcards': 'true' })
    );

    expect(mockPrepareDeck).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'a.html',
        workspace: expect.objectContaining({
          location: FAKE_WORKSPACE_LOCATION,
        }),
      })
    );
    expect(result.warnings).toEqual(['zip-partly-recovered']);
  });

  it('threads the userId into every deck conversion so zip uploads are guarded', async () => {
    const fileNames = ['a.html', 'b.html', 'c.html', 'd.html'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      true,
      settings,
      workspace,
      undefined,
      4242
    );

    expect(mockPrepareDeckInfoOnly).toHaveBeenCalled();
    for (const call of mockPrepareDeckInfoOnly.mock.calls) {
      expect(call[0].userId).toBe(4242);
    }
  });

  const previousMaxPython = process.env.MAX_PYTHON_WORKERS;
  const previousConversionWorkers = process.env.CONVERSION_WORKERS;

  afterEach(() => {
    if (previousMaxPython === undefined) {
      delete process.env.MAX_PYTHON_WORKERS;
    } else {
      process.env.MAX_PYTHON_WORKERS = previousMaxPython;
    }
    if (previousConversionWorkers === undefined) {
      delete process.env.CONVERSION_WORKERS;
    } else {
      process.env.CONVERSION_WORKERS = previousConversionWorkers;
    }
  });

  it('builds each batched deck in its own workspace, never at a path two decks could share', async () => {
    const fileNames = ['deck0.html', 'deck1.html', 'deck2.html'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `${FAKE_WORKSPACE_LOCATION}/${name}.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    process.env.MAX_PYTHON_WORKERS = '1';

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(mockPrepareDeckInfoOnly).toHaveBeenCalledTimes(fileNames.length);
    for (const call of mockPrepareDeckInfoOnly.mock.calls) {
      const [, deckSubWorkspace, outputWorkspace] = call;
      expect(outputWorkspace).toBe(deckSubWorkspace);
      expect(deckSubWorkspace.location).not.toBe(FAKE_WORKSPACE_LOCATION);
    }
  });

  it('falls through to single-file path when only one file is in the zip', async () => {
    const fileNames = ['only.html'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 1,
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(mockPrepareDeck).toHaveBeenCalledTimes(1);
    expect(mockPrepareDeckInfoOnly).not.toHaveBeenCalled();
  });

  // Two files take the all-in-one path (cap 2 → one chunk). Sharing one
  // workspace means the second conversion overwrites the first's deck_info.json
  // before the Python child reads it, so both build the same deck and one is
  // lost — while the user is still billed for both.
  it('gives every all-in-one conversion its own workspace', async () => {
    const fileNames = ['first.html', 'second.html'];
    let subdirCount = 0;
    (Workspace as unknown as Record<string, Mock>).subdir = vi
      .fn()
      .mockImplementation(function () {
        return {
          location: `${FAKE_WORKSPACE_LOCATION}/sub-${subdirCount++}`,
        };
      });

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        name,
        apkg: Buffer.from(''),
        deck: [],
        cardCount: 1,
      })
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(mockPrepareDeck).toHaveBeenCalledTimes(2);
    const usedLocations = mockPrepareDeck.mock.calls.map(
      (call) => call[0].workspace.location
    );
    expect(new Set(usedLocations).size).toBe(2);
    expect(usedLocations).not.toContain(FAKE_WORKSPACE_LOCATION);
  });

  it('caps batch chunks at the derived per-worker Python budget (default 2)', async () => {
    const fileCount = 12;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    let runBatchCallCount = 0;
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) => {
            runBatchCallCount += 1;
            return Promise.resolve(entries.map((e) => e.output));
          }),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    delete process.env.MAX_PYTHON_WORKERS;
    delete process.env.CONVERSION_WORKERS;

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(runBatchCallCount).toBeLessThanOrEqual(2);
  });

  it('respects the derived per-worker cap from MAX_PYTHON_WORKERS and pool size', async () => {
    process.env.MAX_PYTHON_WORKERS = '4';
    process.env.CONVERSION_WORKERS = '2';

    const fileCount = 6;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    let runBatchCallCount = 0;
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) => {
            runBatchCallCount += 1;
            return Promise.resolve(entries.map((e) => e.output));
          }),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(runBatchCallCount).toBeLessThanOrEqual(2);
  });

  it('rebuilds every deck individually when the whole batch build fails', async () => {
    const fileCount = 8;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        name,
        apkg: Buffer.from('fake-apkg'),
        deck: [],
        cardCount: 1,
        mcqCount: 0,
        mcqSkippedCount: 0,
        droppedImageCount: 0,
        expiredNotionImageCount: 0,
        emptyBackCount: 0,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi.fn().mockRejectedValue(new Error('Python batch failed')),
      };
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(fileCount);
    expect(
      result.warnings?.some((w) => w.includes('could not be converted')) ??
        false
    ).toBe(false);
  });

  it('threads the plain-text fallback image count onto a rebuilt straggler package', async () => {
    const fileNames = ['deck0.html'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        name,
        apkg: Buffer.from('fake-apkg'),
        deck: [],
        cardCount: 1,
        mcqCount: 0,
        mcqSkippedCount: 0,
        droppedImageCount: 2,
        plainTextFallbackImageCount: 2,
        expiredNotionImageCount: 0,
        emptyBackCount: 0,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi.fn().mockRejectedValue(new Error('Python batch failed')),
      };
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(1);
    expect(result.packages[0].droppedImageCount).toBe(2);
    expect(result.packages[0].plainTextFallbackImageCount).toBe(2);
  });

  it('retries a deck individually when the batch produced no apkg for it', async () => {
    const fileCount = 8;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        name,
        apkg: Buffer.from('fake-apkg'),
        deck: [],
        cardCount: 1,
        mcqCount: 0,
        mcqSkippedCount: 0,
        droppedImageCount: 0,
        expiredNotionImageCount: 0,
        emptyBackCount: 0,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(
              entries
                .filter((e) => !e.output.includes('deck3.html'))
                .map((e) => e.output)
            )
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(fileCount);
    const retriedNames = mockPrepareDeck.mock.calls.map((call) => call[0].name);
    expect(retriedNames).toEqual(['deck3.html']);
  });

  it('does not retry a deck the batch skipped because it had zero cards', async () => {
    const fileCount = 8;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: name === 'deck5.html' ? 0 : 1,
        needsIndividualBuild: false,
      })
    );

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(
              entries
                .filter((e) => !e.output.includes('deck5.html'))
                .map((e) => e.output)
            )
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(fileCount - 1);
    expect(mockPrepareDeck).not.toHaveBeenCalled();
  });

  it('skips one file that fails to convert in the batch path and returns the rest', async () => {
    const fileCount = 8;
    const fileNames = Array.from(
      { length: fileCount },
      (_, i) => `deck${i}.html`
    );

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) => {
      if (name === 'deck3.html') {
        return Promise.reject(new Error('docx_parse_failed: unreadable'));
      }
      return Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      });
    });

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    const names = result.packages.map((p) => p.name);
    expect(names).toHaveLength(fileCount - 1);
    expect(names).not.toContain('deck3.html');
    expect(result.warnings).toContain(
      'deck3.html could not be converted and was skipped. The rest of your upload converted — try uploading that file on its own.'
    );
  });

  it('fails a zip whose batch holds a Word file too long to convert', async () => {
    const fileNames = [
      ...Array.from({ length: 7 }, (_, i) => `deck${i}.html`),
      'Thesis.docx',
    ];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) => {
      if (name === 'Thesis.docx') {
        return Promise.reject(new WordDocumentTooLongError(50_000_000));
      }
      return Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      });
    });

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    await expect(
      getPackagesFromZip(
        Buffer.from('fake-zip') as unknown as Uint8Array,
        false,
        new CardOption({}),
        { location: FAKE_WORKSPACE_LOCATION } as Workspace
      )
    ).rejects.toBeInstanceOf(WordDocumentTooLongError);
  });

  it('threads the card limit into a single-content zip and returns cardsHeldBack', async () => {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(['only.html']),
        files: [{ name: 'only.html', contents: '<html></html>' }],
      };
    });

    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 21,
      cardsHeldBack: 9,
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace,
      undefined,
      null,
      { cardLimit: 21 }
    );

    expect(mockPrepareDeck).toHaveBeenCalledTimes(1);
    expect(mockPrepareDeck.mock.calls[0][0].cardLimit).toBe(21);
    expect(result.cardsHeldBack).toBe(9);
  });

  it('does not apply the card limit when the zip holds multiple content files', async () => {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(['a.html', 'b.html']),
        files: [
          { name: 'a.html', contents: '<html></html>' },
          { name: 'b.html', contents: '<html></html>' },
        ],
      };
    });

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        name,
        apkg: Buffer.from(''),
        deck: [],
        cardCount: 1,
        cardsHeldBack: 5,
      })
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace,
      undefined,
      null,
      { cardLimit: 21 }
    );

    expect(mockPrepareDeck).toHaveBeenCalledTimes(2);
    for (const call of mockPrepareDeck.mock.calls) {
      expect(call[0].cardLimit).toBeUndefined();
    }
    expect(result.cardsHeldBack).toBeUndefined();
  });

  it('returns empty packages when fileContents is undefined', async () => {
    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      undefined,
      false,
      settings,
      workspace
    );

    expect(result.packages).toEqual([]);
  });
});

describe('getPackagesFromZip — encrypted PDFs', () => {
  const PASSWORD_SENTINEL_PREFIX = 'PDF_NEEDS_PASSWORD\x00';

  const previousMaxPython = process.env.MAX_PYTHON_WORKERS;
  const previousConversionWorkers = process.env.CONVERSION_WORKERS;

  afterEach(() => {
    if (previousMaxPython === undefined) {
      delete process.env.MAX_PYTHON_WORKERS;
    } else {
      process.env.MAX_PYTHON_WORKERS = previousMaxPython;
    }
    if (previousConversionWorkers === undefined) {
      delete process.env.CONVERSION_WORKERS;
    } else {
      process.env.CONVERSION_WORKERS = previousConversionWorkers;
    }
  });

  it('skips every locked PDF and still converts the rest, warning once per locked file', async () => {
    process.env.MAX_PYTHON_WORKERS = '8';
    process.env.CONVERSION_WORKERS = '1';

    const fileNames = ['Ch1.pdf', 'notes.html', 'Ch2.pdf'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: Buffer.from(name) })),
      };
    });

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) => {
      if (name.endsWith('.pdf')) {
        return Promise.reject(new Error(`${PASSWORD_SENTINEL_PREFIX}${name}`));
      }
      return Promise.resolve({
        name,
        apkg: Buffer.from(''),
        deck: [],
        cardCount: 4,
        mcqCount: 0,
        mcqSkippedCount: 0,
      });
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages).toHaveLength(1);
    expect(result.packages[0].name).toBe('notes.html');
    expect(result.warnings).toEqual([
      '2 password-protected PDFs were skipped: Ch1.pdf, Ch2.pdf. Unlock each in Preview or Adobe Reader, save a copy, and upload them on their own.',
    ]);
  });

  it('skips locked PDFs in the batch path without aborting the whole job', async () => {
    process.env.MAX_PYTHON_WORKERS = '2';
    process.env.CONVERSION_WORKERS = '1';

    const fileNames = ['Ch1.pdf', 'Ch2.pdf', 'Ch3.pdf', 'good.html'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: Buffer.from(name) })),
      };
    });

    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) => {
      if (name.endsWith('.pdf')) {
        return Promise.reject(new Error(`${PASSWORD_SENTINEL_PREFIX}${name}`));
      }
      return Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 2,
        mcqCount: 0,
        mcqSkippedCount: 0,
        needsIndividualBuild: false,
      });
    });

    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });

    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages.map((p) => p.name)).toEqual(['good.html']);
    expect(result.warnings).toContain(
      '3 password-protected PDFs were skipped: Ch1.pdf, Ch2.pdf, Ch3.pdf. Unlock each in Preview or Adobe Reader, save a copy, and upload them on their own.'
    );
  });

  it('skips a file whose converter throws a non-password error and returns the rest', async () => {
    process.env.MAX_PYTHON_WORKERS = '8';
    process.env.CONVERSION_WORKERS = '1';

    const fileNames = ['notes.html', 'broken.pdf'];

    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: Buffer.from(name) })),
      };
    });

    mockPrepareDeck.mockImplementation(({ name }: { name: string }) => {
      if (name === 'broken.pdf') {
        return Promise.reject(new Error('pdfinfo_failed: corrupt stream'));
      }
      return Promise.resolve({
        name,
        apkg: Buffer.from(''),
        deck: [],
        cardCount: 1,
      });
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      settings,
      workspace
    );

    expect(result.packages.map((p) => p.name)).toEqual(['notes.html']);
    expect(result.warnings).toContain(
      'broken.pdf could not be converted and was skipped. The rest of your upload converted — try uploading that file on its own.'
    );
  });

  it.each([
    ['too large to parse', HtmlTooLargeToParseError],
    ['nested too deeply', HtmlNestedTooDeeplyError],
  ])('fails the whole zip when one HTML page is %s', async (_why, Refusal) => {
    const fileNames = ['notes.html', 'Huge page.html'];
    process.env.MAX_PYTHON_WORKERS = '8';
    process.env.CONVERSION_WORKERS = '1';
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({
          name,
          contents: Buffer.from(name),
        })),
      };
    });
    mockPrepareDeck.mockImplementation(({ name }: { name: string }) => {
      if (name === 'Huge page.html') {
        return Promise.reject(new Refusal());
      }
      return Promise.resolve({
        name,
        apkg: Buffer.from(''),
        deck: [],
        cardCount: 1,
      });
    });

    await expect(
      getPackagesFromZip(
        Buffer.from('fake-zip') as unknown as Uint8Array,
        false,
        new CardOption({}),
        { location: FAKE_WORKSPACE_LOCATION } as Workspace
      )
    ).rejects.toBeInstanceOf(Refusal);
  });

  describe('a Word file too long to convert', () => {
    function zipOf(fileNames: string[]) {
      process.env.MAX_PYTHON_WORKERS = '8';
      process.env.CONVERSION_WORKERS = '1';
      mockZipHandlerClass.mockImplementation(function () {
        return {
          build: vi.fn().mockResolvedValue(undefined),
          getFileNames: vi.fn().mockReturnValue(fileNames),
          files: fileNames.map((name) => ({
            name,
            contents: Buffer.from(name),
          })),
        };
      });
      mockPrepareDeck.mockImplementation(({ name }: { name: string }) => {
        if (name.endsWith('.docx')) {
          return Promise.reject(new WordDocumentTooLongError(50_000_000));
        }
        return Promise.resolve({
          name,
          apkg: Buffer.from(''),
          deck: [],
          cardCount: 1,
        });
      });
      return getPackagesFromZip(
        Buffer.from('fake-zip') as unknown as Uint8Array,
        false,
        new CardOption({}),
        { location: FAKE_WORKSPACE_LOCATION } as Workspace
      );
    }

    it.each([[['notes.html', 'Thesis.docx']], [['Thesis.docx']]])(
      'fails the whole zip %j instead of shipping a deck without the Word file',
      async (fileNames) => {
        await expect(zipOf(fileNames)).rejects.toBeInstanceOf(
          WordDocumentTooLongError
        );
      }
    );

    it('fails the whole zip with Claude cards on', async () => {
      const fileNames = ['notes.html', 'Thesis.docx'];
      mockZipHandlerClass.mockImplementation(function () {
        return {
          build: vi.fn().mockResolvedValue(undefined),
          getFileNames: vi.fn().mockReturnValue(fileNames),
          files: fileNames.map((name) => ({
            name,
            contents: Buffer.from(name),
          })),
        };
      });
      mockPrepareDeck.mockRejectedValue(
        new WordDocumentTooLongError(50_000_000)
      );

      await expect(
        getPackagesFromZip(
          Buffer.from('fake-zip') as unknown as Uint8Array,
          true,
          new CardOption({ 'claude-ai-flashcards': 'true' }),
          { location: FAKE_WORKSPACE_LOCATION } as Workspace
        )
      ).rejects.toBeInstanceOf(WordDocumentTooLongError);
      expect(mockPrepareDeck).toHaveBeenCalledTimes(1);
    });
  });
});

describe('getPackagesFromZip — toggles Cherry-pick left out', () => {
  const zipOf = (fileNames: string[]) => {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });
  };

  const run = () =>
    getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({ cherry: 'true' }),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

  it('carries the count onto the package of a single-file zip', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 1,
      cherrySkippedCount: 4,
    });

    const result = await run();

    expect(result.packages.map((p) => p.cherrySkippedCount)).toEqual([4]);
  });

  it('carries the folded nested toggle count onto the package of a single-file zip', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 2,
      foldedToggleCount: 5,
    });

    const result = await run();

    expect(result.packages.map((p) => p.foldedToggleCount)).toEqual([5]);
  });

  it('carries the Notion-export empty-back count onto the package of a single-file zip', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 1,
      emptyBackCount: 3,
      notionEmptyBackCount: 2,
    });

    const result = await run();

    expect(
      result.packages.map((p) => [p.emptyBackCount, p.notionEmptyBackCount])
    ).toEqual([[3, 2]]);
  });

  it('carries the lines the card limit left out onto the package of a single-file zip', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 4,
      cardsHeldBack: 0,
      cardsLeftOut: 6,
    });

    const result = await run();

    expect(result.packages.map((p) => p.cardsLeftOut)).toEqual([6]);
  });

  it('carries the blank-back count onto the package of a single-file zip', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue({
      name: 'only.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 4,
      emptyBackCount: 0,
      blankBackCount: 4,
    });

    const result = await run();

    expect(result.packages.map((p) => p.blankBackCount)).toEqual([4]);
  });

  it('carries each file blank-back count onto its package in a batch build', async () => {
    const fileNames = Array.from({ length: 8 }, (_, i) => `deck${i}.html`);
    zipOf(fileNames);
    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        blankBackCount: fileNames.indexOf(name),
        needsIndividualBuild: false,
      })
    );
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });
    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const result = await run();

    expect(
      result.packages.map((p) => p.blankBackCount).sort((x, y) => x - y)
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('carries each file count onto its package in a batch build', async () => {
    const fileNames = Array.from({ length: 8 }, (_, i) => `deck${i}.html`);
    zipOf(fileNames);
    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        cherrySkippedCount: fileNames.indexOf(name),
        needsIndividualBuild: false,
      })
    );
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });
    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const result = await run();

    expect(
      result.packages.map((p) => p.cherrySkippedCount).sort((x, y) => x - y)
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('carries each file folded nested toggle count onto its package in a batch build', async () => {
    const fileNames = Array.from({ length: 8 }, (_, i) => `deck${i}.html`);
    zipOf(fileNames);
    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        foldedToggleCount: fileNames.indexOf(name),
        needsIndividualBuild: false,
      })
    );
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(entries.map((e) => e.output))
          ),
      };
    });
    vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
      Buffer.from('fake-apkg')
    );

    const result = await run();

    expect(
      result.packages.map((p) => p.foldedToggleCount).sort((x, y) => x - y)
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('getPackagesFromZip — empty-deck reason', () => {
  const singleFileZip = (name: string) => {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue([name]),
        files: [{ name, contents: 'x' }],
      };
    });
  };

  const runSingleFile = () =>
    getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({}),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

  it('lets a PDF that needs the person to choose reach the upload, not become a failed file', async () => {
    singleFileZip('scan.pdf');
    const sentinel = buildPdfFallbackChoiceSentinel({
      reason: 'no_text',
      pageCount: 9,
    });
    mockPrepareDeck.mockRejectedValue(new Error(sentinel));

    await expect(runSingleFile()).rejects.toThrow(sentinel);
  });

  it('does the same when the scanned PDF sits beside other files', async () => {
    const names = ['notes.txt', 'scan.pdf', 'more.txt'];
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(names),
        files: names.map((name) => ({ name, contents: 'x' })),
      };
    });
    const sentinel = buildPdfFallbackChoiceSentinel({
      reason: 'no_text',
      pageCount: 9,
    });
    const convert = async ({ name }: { name: string }) => {
      if (name === 'scan.pdf') throw new Error(sentinel);
      return { name, cardCount: 2, deck: [] };
    };
    mockPrepareDeck.mockImplementation(convert);
    mockPrepareDeckInfoOnly.mockImplementation(convert);

    await expect(runSingleFile()).rejects.toThrow(sentinel);
  });

  it('carries no_toggles when the only file threw an EmptyDeckError', async () => {
    singleFileZip('notes.txt');
    mockPrepareDeck.mockRejectedValue(
      new EmptyDeckError(undefined, 'no_toggles')
    );

    const result = await runSingleFile();

    expect(result.packages).toHaveLength(0);
    expect(result.emptyReason).toBe('no_toggles');
  });

  it('carries all_filtered from a zero-card result that was not thrown', async () => {
    singleFileZip('filtered.html');
    mockPrepareDeck.mockResolvedValue({
      name: 'filtered.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 0,
      emptyReason: 'all_filtered',
    });

    const result = await runSingleFile();

    expect(result.emptyReason).toBe('all_filtered');
  });

  it('does not attach a reason when the upload produced cards', async () => {
    singleFileZip('good.html');
    mockPrepareDeck.mockResolvedValue({
      name: 'good.html',
      apkg: Buffer.from(''),
      deck: [],
      cardCount: 3,
    });

    const result = await runSingleFile();

    expect(result.emptyReason).toBeUndefined();
  });
});

describe('getPackagesFromZip — Anki package renamed as zip', () => {
  it('answers a zip of decks as a deck upload, not as an empty source', async () => {
    const fileNames = ['Biology.apkg', 'Chemistry.apkg', '.DS_Store'];
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: 'x' })),
      };
    });

    await expect(
      getPackagesFromZip(
        Buffer.from('fake-zip') as unknown as Uint8Array,
        false,
        new CardOption({}),
        { location: FAKE_WORKSPACE_LOCATION } as Workspace
      )
    ).rejects.toThrow(/already an Anki deck/);
    expect(mockPrepareDeck).not.toHaveBeenCalled();
  });

  it('rejects the upload before any conversion runs', async () => {
    const fileNames = ['collection.anki2', 'media', '0', '1', '2'];
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: 'x' })),
      };
    });

    const settings = new CardOption({});
    const workspace = { location: FAKE_WORKSPACE_LOCATION } as Workspace;

    await expect(
      getPackagesFromZip(
        Buffer.from('fake-zip') as unknown as Uint8Array,
        false,
        settings,
        workspace
      )
    ).rejects.toThrow(/already an Anki deck/);

    expect(mockPrepareDeck).not.toHaveBeenCalled();
    expect(mockPrepareDeckInfoOnly).not.toHaveBeenCalled();
  });
});

describe('getPackagesFromZip — the deck file each package wrote', () => {
  function zipOf(fileNames: string[]) {
    mockZipHandlerClass.mockImplementation(function () {
      return {
        build: vi.fn().mockResolvedValue(undefined),
        getFileNames: vi.fn().mockReturnValue(fileNames),
        files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
      };
    });
  }

  function preparedDeck(name: string) {
    return {
      name,
      apkg: Buffer.from('fake-apkg'),
      apkgPath: `/fake/built/${name}.apkg`,
      deck: [],
      cardCount: 1,
      mcqCount: 0,
      mcqSkippedCount: 0,
      droppedImageCount: 0,
      expiredNotionImageCount: 0,
      emptyBackCount: 0,
    };
  }

  it('records the batch output path on a batch package and the rebuilt path on a straggler', async () => {
    const fileNames = Array.from({ length: 8 }, (_, i) => `deck${i}.html`);
    zipOf(fileNames);
    mockPrepareDeckInfoOnly.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve({
        deckInfoPath: `/fake/${name}/deck_info.json`,
        outputPath: `/fake/${name}/out.apkg`,
        name,
        inputFileName: name,
        deck: [],
        cardCount: 1,
        needsIndividualBuild: false,
      })
    );
    mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
      Promise.resolve(preparedDeck(name))
    );
    mockCardGeneratorClass.mockImplementation(function () {
      return {
        runBatch: vi
          .fn()
          .mockImplementation((entries: Array<{ output: string }>) =>
            Promise.resolve(
              entries
                .filter((e) => !e.output.includes('deck3.html'))
                .map((e) => e.output)
            )
          ),
      };
    });

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({}),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

    const recorded = new Map(result.packages.map((p) => [p.name, p.apkgPath]));
    expect(recorded.get('deck0.html')).toBe('/fake/deck0.html/out.apkg');
    expect(recorded.get('deck3.html')).toBe('/fake/built/deck3.html.apkg');
  });

  it('records the built path on an all-in-one package', async () => {
    zipOf(['only.html']);
    mockPrepareDeck.mockResolvedValue(preparedDeck('only.html'));

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      false,
      new CardOption({}),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

    expect(result.packages.map((p) => p.apkgPath)).toEqual([
      '/fake/built/only.html.apkg',
    ]);
  });

  it('records the built path on a Claude package', async () => {
    zipOf(['a.html', 'b.html']);
    mockPrepareDeck.mockResolvedValue(preparedDeck('a.html'));

    const result = await getPackagesFromZip(
      Buffer.from('fake-zip') as unknown as Uint8Array,
      true,
      new CardOption({ 'claude-ai-flashcards': 'true' }),
      { location: FAKE_WORKSPACE_LOCATION } as Workspace
    );

    expect(result.packages.map((p) => p.apkgPath)).toEqual([
      '/fake/built/a.html.apkg',
    ]);
  });
});
