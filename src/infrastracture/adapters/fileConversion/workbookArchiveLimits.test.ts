import { strToU8, zipSync } from 'fflate';

import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';
import {
  handBuiltZip,
  workbookOfCards,
  workbookWithParts,
  withDirectoryEntryRepeated,
  withEndRecordCutShort,
  withLocalHeaderPastEnd,
  zip64SizesField,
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

describe('refuseOversizedWorkbookArchive with an archive it cannot fully read', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function refusal(archive: Buffer): unknown {
    try {
      refuseOversizedWorkbookArchive(archive, SMALL_LIMITS);
    } catch (err) {
      return err;
    }
    return null;
  }

  it.each([
    ['has no end record', workbookOfCards(3).subarray(0, 200)],
    [
      'has its end record cut short',
      withEndRecordCutShort(workbookOfCards(3), 12),
    ],
    [
      'points at a local header cut off at the end of the file',
      withLocalHeaderPastEnd(workbookOfCards(3), 10),
    ],
    [
      'points at a local header past the end of the file',
      withLocalHeaderPastEnd(workbookOfCards(3), -100),
    ],
    [
      'compresses a part with a method SheetJS does not read',
      handBuiltZip([
        { name: 'a.xml', content: Buffer.from('<a/>'), method: 12 },
      ]),
    ],
    [
      'stores a part whose data runs past the end of the file',
      handBuiltZip([
        {
          name: 'a.xml',
          content: Buffer.from('<a/>'),
          method: 0,
          declaredSize: 4,
        },
      ]).subarray(0, 36),
    ],
  ])('refuses an archive that %s as damaged', (_case, archive) => {
    expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
  });

  it('refuses a part declaring more than the budget though it inflates to little', () => {
    const archive = handBuiltZip([
      {
        name: 'xl/sharedStrings.xml',
        content: Buffer.from('<sst/>'),
        declaredSize: SMALL_LIMITS.maxInflatedBytes + 1,
      },
    ]);

    expect(refusal(archive)).toBeInstanceOf(ZipDecompressedTooLargeError);
  });

  it.each([
    ['the local header', { localExtra: zip64SizesField(2 ** 40, 10) }],
    [
      'the directory entry',
      {
        localExtra: zip64SizesField(0, 0),
        directoryExtra: zip64SizesField(2 ** 40, 10),
      },
    ],
  ])('refuses a ZIP64 size in %s past the budget', (_where, extras) => {
    const archive = handBuiltZip([
      {
        name: 'xl/sharedStrings.xml',
        content: Buffer.from('<sst/>'),
        ...extras,
      },
    ]);

    expect(refusal(archive)).toBeInstanceOf(ZipDecompressedTooLargeError);
  });

  it('lets through a part whose ZIP64 field states its real size', () => {
    const content = Buffer.from('<sst/>');
    const archive = handBuiltZip([
      {
        name: 'xl/sharedStrings.xml',
        content,
        localExtra: zip64SizesField(content.length, 8),
      },
    ]);

    expect(refusal(archive)).toBeNull();
  });

  it.each([
    'Index.zip',
    'INDEX.ZIP',
    'nested/index.zip',
    'Index\u0000.zip',
    'Index/Document.iwa',
    'Index/Tables/DataList.IWA',
  ])(
    'refuses an archive holding %s, which SheetJS opens as another archive',
    (name) => {
      const archive = Buffer.from(
        zipSync({ [name]: zipSync({ 'a.xml': strToU8('<a/>') }) })
      );

      expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
    }
  );
});
