import { strToU8, zipSync } from 'fflate';

import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';
import {
  entryInsideAnother,
  handBuiltZip,
  workbookOfCards,
  workbookWithDataDescriptors,
  workbookWithParts,
  withDirectoryEntryRepeated,
  withEndRecordCutShort,
  withLocalHeaderPastEnd,
  zip64FieldCutShort,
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

  it('adds up what every part inflates to', () => {
    const archive = workbookWithParts(1, {
      'xl/media/image1.bin': new Uint8Array(40 * KB),
      'xl/media/image2.bin': new Uint8Array(40 * KB),
    });

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      ZipDecompressedTooLargeError
    );
  });

  it('refuses directory entries that point at the same data as damaged', () => {
    const archive = withDirectoryEntryRepeated(
      workbookWithParts(1, { 'xl/media/image1.bin': new Uint8Array(KB) }),
      'xl/media/image1.bin',
      4
    );

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      DamagedWorkbookArchiveError
    );
  });

  it('refuses an entry whose data sits inside another entry as damaged', () => {
    const archive = entryInsideAnother(
      { name: 'xl/media/outer.bin', content: Buffer.from('outer') },
      { name: 'xl/media/inner.bin', content: Buffer.from('inner') }
    );

    expect(() => refuseOversizedWorkbookArchive(archive, SMALL_LIMITS)).toThrow(
      DamagedWorkbookArchiveError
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

  it('charges stored parts what they hold', () => {
    const stored = (bytes: number) =>
      Buffer.from(
        zipSync({ 'xl/media/image1.bin': new Uint8Array(bytes) }, { level: 0 })
      );

    expect(() =>
      refuseOversizedWorkbookArchive(
        stored(SMALL_LIMITS.maxInflatedBytes + 1),
        SMALL_LIMITS
      )
    ).toThrow(ZipDecompressedTooLargeError);
    expect(() =>
      refuseOversizedWorkbookArchive(
        stored(SMALL_LIMITS.maxInflatedBytes / 2),
        SMALL_LIMITS
      )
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
    ['the local header', 'localExtra'],
    ['the directory entry', 'directoryExtra'],
  ])(
    'refuses stored parts that overlap through a ZIP64 compressed size in %s',
    (_where, extraKey) => {
      const first = Buffer.from('<a/>');
      const second = { name: 'b.xml', content: Buffer.from('<b/>'), method: 0 };
      const secondRecordBytes = 30 + second.name.length + second.content.length;
      const reachingIntoSecond = zip64SizesField(
        first.length,
        first.length + secondRecordBytes
      );
      const archive = handBuiltZip([
        {
          name: 'a.xml',
          content: first,
          method: 0,
          localExtra: zip64SizesField(first.length, 0),
          [extraKey]: reachingIntoSecond,
        },
        second,
      ]);

      expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
      expect(console.info).toHaveBeenCalledWith(
        '[xlsx] workbook archive refused before reading',
        expect.objectContaining({ reason: 'overlapping' })
      );
    }
  );

  it('refuses a stored part whose ZIP64 compressed size runs past the end of the file as damaged', () => {
    const content = Buffer.from('<a/>');
    const archive = handBuiltZip([
      {
        name: 'a.xml',
        content,
        method: 0,
        localExtra: zip64SizesField(content.length, 10 * KB),
      },
    ]);

    expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
  });

  it.each([4, 5, 6, 7, 8, 9, 10, 11])(
    'refuses a ZIP64 field cut short to %i bytes in the local header as damaged',
    (payloadBytes) => {
      const archive = handBuiltZip([
        {
          name: 'xl/sharedStrings.xml',
          content: Buffer.from('<sst/>'),
          localExtra: zip64FieldCutShort(payloadBytes),
        },
      ]);

      expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
    }
  );

  it.each([4, 5, 6, 7, 8, 9, 10, 11])(
    'refuses a ZIP64 field cut short to %i bytes in the directory entry as damaged',
    (payloadBytes) => {
      const content = Buffer.from('<sst/>');
      const archive = handBuiltZip([
        {
          name: 'xl/sharedStrings.xml',
          content,
          localExtra: zip64SizesField(content.length, 8),
          directoryExtra: zip64FieldCutShort(payloadBytes),
        },
      ]);

      expect(refusal(archive)).toBeInstanceOf(DamagedWorkbookArchiveError);
    }
  );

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

describe('refuseOversizedWorkbookArchive with a part that declares size 0', () => {
  const SHEETJS_FIRST_BUFFER = 1 << 18;
  const SHEETJS_WINDOW = 32767;

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function withBudget(archive: Buffer, maxInflatedBytes: number): unknown {
    try {
      refuseOversizedWorkbookArchive(archive, {
        maxEntries: 20,
        maxInflatedBytes,
      });
    } catch (err) {
      return err;
    }
    return null;
  }

  it.each([
    ['a small part', 16, SHEETJS_FIRST_BUFFER],
    ['a large part', 200 * KB, 2 * (200 * KB + SHEETJS_WINDOW)],
  ])(
    'charges %s the buffer SheetJS grows while inflating it',
    (_case, contentBytes, charge) => {
      const archive = handBuiltZip([
        {
          name: 'xl/media/image1.bin',
          content: Buffer.alloc(contentBytes, 1),
          declaredSize: 0,
        },
      ]);

      expect(withBudget(archive, charge - 1)).toBeInstanceOf(
        ZipDecompressedTooLargeError
      );
      expect(withBudget(archive, charge)).toBeNull();
    }
  );

  it('charges nothing for an empty deflate stream, which SheetJS does not inflate', () => {
    const archive = handBuiltZip(
      Array.from({ length: 20 }, (_, index) => ({
        name: `xl/media/empty${index}.bin`,
        content: Buffer.alloc(0),
        declaredSize: 0,
      }))
    );

    expect(withBudget(archive, 1)).toBeNull();
  });

  it('lets a workbook whose sizes follow the data, as LibreOffice writes it, through', () => {
    const archive = workbookWithDataDescriptors(50);

    expect(withBudget(archive, 16 * 1024 * KB)).toBeNull();
  });
});
