import type { Archiver, ArchiverOptions } from 'archiver';
import { vi } from 'vitest';

import PackEditedApkgUseCase from './PackEditedApkgUseCase';
import { buildLegacyApkg } from '../../test/fixtures/apkg/buildLegacyCollection';

const zipFailure = new Error('zip module failed');

vi.mock('../../lib/archiver/createZipArchive', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../lib/archiver/createZipArchive')
    >();
  return {
    createZipArchive: (options: ArchiverOptions): Archiver => {
      const archive = actual.createZipArchive(options);
      archive.finalize = () => {
        archive.emit('error', zipFailure);
        return Promise.reject(zipFailure);
      };
      return archive;
    },
  };
});

function settleRejectionTracking(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

describe('PackEditedApkgUseCase when the zip writer fails', () => {
  it('rejects with the zip error and leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      await expect(
        new PackEditedApkgUseCase().execute({
          sourceBytes: buildLegacyApkg(),
          filename: 'deck.apkg',
          edits: [],
        })
      ).rejects.toBe(zipFailure);
      await settleRejectionTracking();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    expect(unhandled).toEqual([]);
  });
});
