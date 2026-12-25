import { strToU8, zipSync } from 'fflate';

import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';
import {
  workbookOfCards,
  workbookWithParts,
  withDirectoryEntryRepeated,
} from '../../../test/fakes/workbookArchives';
import { zipWithUndecodableEntries } from '../../../test/fakes/zipsUnderstatingTheirSize';
import {
  DamagedWorkbookArchiveError,
  refuseOversizedWorkbookArchive,
} from './workbookArchiveLimits';

const KB = 1024;
const SMALL_LIMITS = { maxEntries: 20, maxInflatedBytes: 64 * KB };

describe('refuseOversizedWorkbookArchive', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lets a real workbook through', () => {
    expect(() =>
      refuseOversizedWorkbookArchive(workbookOfCards(50), SMALL_LIMITS)
    ).not.toThrow();
  });

  it('refuses one part that inflates past the budget', () => {
    const archive = workbookWithParts(1, {
      'xl/media/image1.bin': new Uint8Array(SMALL_LIMITS.maxInflatedBytes + 1),
    });

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      ZipDecompressedTooLargeError
    );
  });

  it('counts every directory entry that points at the same data', () => {
    const archive = withDirectoryEntryRepeated(
      workbookWithParts(1, { 'xl/media/image1.bin': new Uint8Array(16 * KB) }),
      'xl/media/image1.bin',
      4
    );

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      ZipDecompressedTooLargeError
    );
  });

  it('refuses more entries than the limit before inflating any', () => {
    const parts: Record<string, Uint8Array> = {};
    for (let index = 0; index <= SMALL_LIMITS.maxEntries; index++) {
      parts[`part${index}.xml`] = strToU8('<a/>');
    }

    expect(() =>
      refuseOversizedWorkbookArchive(Buffer.from(zipSync(parts)), SMALL_LIMITS)
    ).toThrow(ZipTooManyEntriesError);
  });

  it('refuses a part whose data does not decode as the damaged-file error', () => {
    const archive = zipWithUndecodableEntries(workbookOfCards(3), [
      'xl/worksheets/sheet1.xml',
    ]);

    let refusal: unknown;
    try {
      refuseOversizedWorkbookArchive(archive, SMALL_LIMITS);
    } catch (err) {
      refusal = err;
    }

    expect(refusal).toBeInstanceOf(DamagedWorkbookArchiveError);
    expect(refusal).toMatchObject({
      name: 'IncompleteZipError',
      code: 'ZIP_INVALID',
      message: DAMAGED_ZIP_MESSAGE,
    });
  });

  it('logs why it refused', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const archive = workbookWithParts(1, {
      'xl/media/image1.bin': new Uint8Array(SMALL_LIMITS.maxInflatedBytes + 1),
    });

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      ZipDecompressedTooLargeError
    );
    expect(info).toHaveBeenCalledWith(
      '[xlsx] workbook archive refused before reading',
      expect.objectContaining({ reason: 'over_budget' })
    );
  });

  it('leaves stored parts alone, since they are read in place', () => {
    const stored = Buffer.from(
      zipSync(
        {
          'xl/media/image1.bin': new Uint8Array(
            SMALL_LIMITS.maxInflatedBytes * 2
          ),
        },
        { level: 0 }
      )
    );

    expect(() =>
      refuseOversizedWorkbookArchive(stored, SMALL_LIMITS)
    ).not.toThrow();
  });
});
