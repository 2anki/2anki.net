import { vi, type Mock } from 'vitest';
import * as nodeFsModule from 'node:fs';
import { setupTests } from '../../test/configure-jest';
import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { createRemoteImageDownloader } from '../../services/NotionService/helpers/downloadRemoteImage';

vi.mock('node:fs', { spy: true });
vi.mock('../../infrastracture/adapters/fileConversion/PrepareDeck');
vi.mock('../../lib/zip/zip');
vi.mock('./convertAnkiAppDecksFromZip', () => ({
  convertAnkiAppDecksFromZip: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../lib/anki/CardGenerator');
vi.mock('../../lib/parser/WorkSpace');

import {
  PrepareDeck,
  prepareDeckInfoOnly,
} from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardGenerator from '../../lib/anki/CardGenerator';
import { ZipHandler } from '../../lib/zip/zip';

const mockPrepareDeck = PrepareDeck as unknown as Mock;
const mockPrepareDeckInfoOnly = prepareDeckInfoOnly as unknown as Mock;
const mockCardGeneratorClass = CardGenerator as unknown as Mock;
const mockZipHandlerClass = ZipHandler as unknown as Mock;

const workspace = { location: '/fake/workspace' } as Workspace;

function zipOf(fileNames: string[]) {
  mockZipHandlerClass.mockImplementation(function () {
    return {
      build: vi.fn().mockResolvedValue(undefined),
      getFileNames: vi.fn().mockReturnValue(fileNames),
      files: fileNames.map((name) => ({ name, contents: '<html></html>' })),
    };
  });
}

function convertZip(
  options: Parameters<typeof getPackagesFromZip>[6] = {}
): ReturnType<typeof getPackagesFromZip> {
  return getPackagesFromZip(
    Buffer.from('fake-zip') as unknown as Uint8Array,
    false,
    new CardOption({}),
    workspace,
    undefined,
    null,
    options
  );
}

function downloadersPassedTo(mock: Mock): unknown[] {
  return mock.mock.calls.map((call) => call[0].remoteImageDownloads);
}

beforeEach(() => {
  setupTests();
  vi.clearAllMocks();
  (Workspace as unknown as Record<string, Mock>).subdir = vi
    .fn()
    .mockReturnValue({ location: '/fake/workspace/sub' });
  mockCardGeneratorClass.mockImplementation(function () {
    return {
      runBatch: vi
        .fn()
        .mockImplementation((entries: Array<{ output: string }>) =>
          Promise.resolve(entries.map((entry) => entry.output))
        ),
    };
  });
  vi.spyOn(nodeFsModule, 'readFileSync').mockReturnValue(
    Buffer.from('fake-apkg')
  );
  mockPrepareDeck.mockImplementation(({ name }: { name: string }) =>
    Promise.resolve({ name, apkg: Buffer.from(''), deck: [], cardCount: 1 })
  );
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
});

describe('getPackagesFromZip remote image download slots', () => {
  it('shares one set of slots across every file of a zip built in batches', async () => {
    zipOf(['a.html', 'b.html', 'c.html', 'd.html']);

    await convertZip();

    const downloaders = downloadersPassedTo(mockPrepareDeckInfoOnly);
    expect(downloaders).toHaveLength(4);
    expect(typeof downloaders[0]).toBe('function');
    expect(new Set(downloaders).size).toBe(1);
  });

  it('shares one set of slots across every file of a zip built in one slot', async () => {
    zipOf(['first.html', 'second.html']);

    await convertZip();

    const downloaders = downloadersPassedTo(mockPrepareDeck);
    expect(downloaders).toHaveLength(2);
    expect(typeof downloaders[0]).toBe('function');
    expect(new Set(downloaders).size).toBe(1);
  });

  it('gives a second zip its own slots', async () => {
    zipOf(['only.html']);

    await convertZip();
    await convertZip();

    const downloaders = downloadersPassedTo(mockPrepareDeck);
    expect(downloaders).toHaveLength(2);
    expect(downloaders[0]).not.toBe(downloaders[1]);
  });

  it('uses the slots of the upload the zip belongs to', async () => {
    zipOf(['first.html', 'second.html']);
    const uploadSlots = createRemoteImageDownloader();

    await convertZip({ remoteImageDownloads: uploadSlots });

    expect(downloadersPassedTo(mockPrepareDeck)).toEqual([
      uploadSlots,
      uploadSlots,
    ]);
  });
});
