import { vi, type MockedFunction } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { strToU8, zipSync } from 'fflate';

import {
  ZipHandler,
  INCOMPLETE_ZIP_MESSAGE,
  DAMAGED_ZIP_MESSAGE,
  MAX_IN_MEMORY_BYTES,
  MAX_EXTRACTED_BYTES,
  MAX_BATCH_EXTRACT_BYTES,
} from './zip';
import { MAX_OLD_GENERATION_SIZE_MB } from '../conversionMemoryLimits';
import { MAX_ARCHIVE_ENTRIES, MAX_RECOVERY_MS } from './zipLimits';
import { MAX_ZIP_DIRECTORY_ENTRIES } from './walkZipDirectory';
import { ZipRecoveryTooLargeError } from './fallback/ZipRecoveryTooLargeError';
import CardOption from '../parser/Settings';
import { processAndPrepareArchiveData } from './fallback/processAndPrepareArchiveData';
import { convertImageToHTML } from '../../infrastracture/adapters/fileConversion/convertImageToHTML';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';
import {
  unlimitedZipPhotoReads,
  zipPhotoReadsCappedAt,
} from '../../test/fakes/zipPhotoReads';

const fflateReads = vi.hoisted(() => ({
  acceptedBytes: [] as number[],
}));

vi.mock('fflate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fflate')>();
  return {
    ...actual,
    unzipSync: (data: Uint8Array, opts?: import('fflate').UnzipOptions) => {
      const filter = opts?.filter;
      if (filter == null) return actual.unzipSync(data, opts);
      let accepted = 0;
      const files = actual.unzipSync(data, {
        ...opts,
        filter: (file) => {
          const keep = filter(file);
          if (keep) accepted += Math.max(file.size, file.originalSize);
          return keep;
        },
      });
      if (accepted > 0) fflateReads.acceptedBytes.push(accepted);
      return files;
    },
  };
});

type RecoveredFiles = Awaited<ReturnType<typeof processAndPrepareArchiveData>>;
const recoveredFiles = vi.hoisted(() => vi.fn());

// A test hands back the files bsdtar recovered; one that cares how many other
// entries it wrote returns the whole { files, entries } result instead.
vi.mock('./fallback/processAndPrepareArchiveData', () => ({
  processAndPrepareArchiveData: async (...args: unknown[]) => {
    const found = await recoveredFiles(...args);
    return Array.isArray(found)
      ? { files: found, entries: found.length, directories: 0 }
      : found;
  },
}));
vi.mock(
  '../../infrastracture/adapters/fileConversion/convertImageToHTML',
  () => ({
    convertImageToHTML: vi.fn(async () => '<p>read from the photo</p>'),
  })
);

const mockedFallback = recoveredFiles as MockedFunction<
  (
    ...args: Parameters<typeof processAndPrepareArchiveData>
  ) => Promise<RecoveredFiles['files'] | RecoveredFiles>
>;

function makeSpillDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ziphandler-spill-'));
}

function buildZip(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, contents] of Object.entries(files)) {
    entries[name] = strToU8(contents);
  }
  return zipSync(entries);
}

function buildBinaryZip(files: Record<string, number>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, size] of Object.entries(files)) {
    // Incompressible-ish payload so fflate keeps it near `size` decompressed;
    // the guard measures decompressed length, which is what we assert on.
    entries[name] = new Uint8Array(size).fill(1);
  }
  return zipSync(entries, { level: 0 });
}

describe('ZipHandler entry-name safety', () => {
  it('drops absolute-path entries while keeping safe entries', async () => {
    const zip = buildZip({
      'safe.html': '<p>safe</p>',
      '/etc/passwd.html': '<p>evil</p>',
    });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, false, new CardOption({}));

    const names = handler.getFileNames();
    expect(names).toContain('safe.html');
    expect(names).not.toContain('/etc/passwd.html');
  });

  it('drops mid-path traversal entries that escape the destination', async () => {
    const zip = buildZip({
      'notes.md': '# notes',
      'a/../../escape.html': '<p>evil</p>',
    });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, false, new CardOption({}));

    const names = handler.getFileNames();
    expect(names).toContain('notes.md');
    expect(names).not.toContain('a/../../escape.html');
    expect(names.some((n) => n.includes('..'))).toBe(false);
  });

  it('drops leading-dot-dot traversal entries', async () => {
    const zip = buildZip({
      'ok.html': '<p>ok</p>',
      '../../../../tmp/evil.html': '<p>evil</p>',
    });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, false, new CardOption({}));

    const names = handler.getFileNames();
    expect(names).toContain('ok.html');
    expect(names.some((n) => n.includes('..'))).toBe(false);
  });

  it('keeps legitimate nested names with spaces and ampersands', async () => {
    const zip = buildZip({
      'Private & Shared/SLE/page.html': '<p>real deck</p>',
      'Private & Shared/SLE/notes.md': '# real',
    });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, false, new CardOption({}));

    const names = handler.getFileNames();
    expect(names).toContain('Private & Shared/SLE/page.html');
    expect(names).toContain('Private & Shared/SLE/notes.md');
  });
});

describe('ZipHandler entry named __proto__', () => {
  function zipWithProtoEntry(): Uint8Array {
    const placeholder = 'zzproto__';
    const zip = Buffer.from(
      zipSync(
        {
          'page.html': strToU8('<p>real deck</p>'),
          'notes.bin': new Uint8Array([7, 7]),
          [placeholder]: new Uint8Array([1, 2, 3]),
        },
        { level: 0 }
      )
    );
    const renamed = Buffer.from('__proto__');
    let at = zip.indexOf(placeholder);
    while (at !== -1) {
      renamed.copy(zip, at);
      at = zip.indexOf(placeholder, at + 1);
    }
    return new Uint8Array(zip);
  }

  it.each([
    ['without a spill dir', undefined],
    ['with a spill dir', 'spill'],
  ])('keeps only the real entries when %s', async (_label, spill) => {
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    const spillDir = spill == null ? undefined : makeSpillDir();

    await handler.build(
      zipWithProtoEntry(),
      false,
      new CardOption({}),
      spillDir
    );

    expect(handler.getFileNames().sort()).toEqual(['notes.bin', 'page.html']);
  });
});

describe('ZipHandler in-memory text guard', () => {
  it('rejects a zip that holds more decoded text than the cap', async () => {
    const big = 'x'.repeat(3 * 1024);
    const zip = buildZip({ 'a.html': big });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      2 * 1024
    );

    await expect(handler.build(zip, true, new CardOption({}))).rejects.toThrow(
      /too large to process/
    );
  });

  it('refuses text over the cap before inflating any of it', async () => {
    const pages: Record<string, string> = {};
    for (let index = 0; index < 4; index++) {
      pages[`page-${index}.html`] = 'x'.repeat(4 * 1024);
    }
    fflateReads.acceptedBytes.length = 0;
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024
    );

    await expect(
      handler.build(buildZip(pages), true, new CardOption({}))
    ).rejects.toMatchObject({
      name: 'ZipTextTooLargeError',
      message: expect.stringMatching(/of text in memory/),
    });
    expect(fflateReads.acceptedBytes).toEqual([]);
  });

  it('inflates text that fills the cap exactly', async () => {
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024
    );

    await handler.build(
      buildZip({
        'a.html': 'x'.repeat(4 * 1024),
        'b.md': 'y'.repeat(4 * 1024),
      }),
      true,
      new CardOption({})
    );

    expect(handler.getFileNames().sort()).toEqual(['a.html', 'b.md']);
  });

  it('accepts a zip whose text stays under the cap', async () => {
    const zip = buildZip({ 'a.html': 'x'.repeat(1024) });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024
    );
    await handler.build(zip, true, new CardOption({}));

    expect(handler.getFileNames()).toEqual(['a.html']);
  });

  it('accumulates text across nested zips', async () => {
    const inner = buildZip({ 'big.html': 'x'.repeat(4 * 1024) });
    const outer = zipSync({ 'nested.zip': inner }, { level: 0 });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      2 * 1024
    );
    await expect(
      handler.build(outer, true, new CardOption({}))
    ).rejects.toThrow(/too large to process/);
  });
});

describe('ZipHandler decompressed-size ceiling', () => {
  it('rejects a highly-compressible zip that decompresses past the ceiling before inflating it', async () => {
    const highlyCompressible = 'a'.repeat(64 * 1024);
    const zip = buildZip({ 'bomb.html': highlyCompressible });
    // The compressed archive is a tiny fraction of its decompressed size — a
    // zip bomb's defining shape — so the compressed-size guard alone lets it in.
    expect(zip.length).toBeLessThan(highlyCompressible.length / 10);

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024 * 1024,
      16 * 1024
    );
    await expect(
      handler.build(zip, true, new CardOption({}))
    ).rejects.toMatchObject({
      name: 'ZipDecompressedTooLargeError',
      message: expect.stringMatching(/decompresses to over/),
    });
    // Aborted in the filter before any entry was inflated into memory.
    expect(handler.files).toHaveLength(0);
  });

  it('accepts a zip whose decompressed size stays under the ceiling', async () => {
    const zip = buildZip({ 'a.html': 'a'.repeat(8 * 1024) });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024 * 1024,
      64 * 1024
    );
    await handler.build(zip, true, new CardOption({}));

    expect(handler.getFileNames()).toEqual(['a.html']);
  });

  it('charges stored entries their copied size when they declare an inflated size of 0', async () => {
    const image = Buffer.alloc(4096, 1);
    const zip = storedZipOfSharedRecord(
      image,
      Array.from({ length: 8 }, (_, index) => ({
        name: `img-${index}.png`,
        size: image.length,
        originalSize: 0,
      }))
    );

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024 * 1024,
      image.length * 4
    );
    await expect(
      handler.build(zip, true, new CardOption({}), makeSpillDir())
    ).rejects.toThrow(/decompresses to over/);
    expect(handler.files).toHaveLength(0);
  });

  it('enforces the decompressed ceiling across nested zips via a shared counter', async () => {
    const inner = buildZip({ 'big.html': 'a'.repeat(32 * 1024) });
    const outer = zipSync({ 'nested.zip': inner }, { level: 0 });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024 * 1024,
      16 * 1024
    );
    await expect(
      handler.build(outer, true, new CardOption({}))
    ).rejects.toThrow(/decompresses to over/);
  });
});

describe('ZipHandler entry-count ceiling', () => {
  const maxEntries = 3;

  function buildManyEntryZip(count: number): Uint8Array {
    const files: Record<string, string> = {};
    for (let index = 0; index < count; index++) {
      files[`page-${index}.html`] = `<p>${index}</p>`;
    }
    return buildZip(files);
  }

  function handlerWithEntryCap(): ZipHandler {
    return new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      maxEntries
    );
  }

  it('rejects an archive with more entries than the cap before inflating any', async () => {
    const handler = handlerWithEntryCap();

    await expect(
      handler.build(
        buildManyEntryZip(maxEntries + 1),
        false,
        new CardOption({})
      )
    ).rejects.toMatchObject({
      name: 'ZipTooManyEntriesError',
      message: expect.stringMatching(/holds over 3 files/),
    });
    expect(handler.files).toHaveLength(0);
  });

  it('accepts an archive at the entry cap', async () => {
    const handler = handlerWithEntryCap();

    await handler.build(
      buildManyEntryZip(maxEntries),
      false,
      new CardOption({})
    );

    expect(handler.getFileNames()).toHaveLength(maxEntries);
  });

  it('counts entries across nested zips with one shared counter', async () => {
    const inner = buildManyEntryZip(maxEntries);
    const outer = zipSync({ 'nested.zip': inner }, { level: 0 });
    const handler = handlerWithEntryCap();

    await expect(
      handler.build(outer, false, new CardOption({}))
    ).rejects.toThrow(/holds over 3 files/);
  });

  it('defaults to the same entry ceiling the zip directory walker uses', () => {
    expect(MAX_ARCHIVE_ENTRIES).toBe(MAX_ZIP_DIRECTORY_ENTRIES);
  });
});

describe('ZipHandler memory ceilings derive from the worker heap cap', () => {
  it('sets the in-memory text ceiling to half the worker old-gen cap, not a 4 GB literal', () => {
    const workerBytes = MAX_OLD_GENERATION_SIZE_MB * 1024 * 1024;
    expect(MAX_IN_MEMORY_BYTES).toBe(Math.floor(workerBytes * 0.5));
    expect(MAX_IN_MEMORY_BYTES).toBeLessThan(workerBytes);
    expect(MAX_IN_MEMORY_BYTES).not.toBe(4 * 1024 * 1024 * 1024);
  });

  it('bounds total extraction by disk budget, comfortably above real large exports', () => {
    // The old ceiling was 0.6× the worker heap (~614MB) because the whole
    // archive inflated into memory at once; batched extraction moved the bound
    // to disk. It must clear the real 643MB paying-user export that motivated
    // the change, and stay a finite named budget.
    expect(MAX_EXTRACTED_BYTES).toBeGreaterThan(700 * 1024 * 1024);
    expect(MAX_EXTRACTED_BYTES).toBe(4 * 1024 * 1024 * 1024);
  });

  it('keeps the per-batch extraction budget far below the worker heap cap', () => {
    const workerBytes = MAX_OLD_GENERATION_SIZE_MB * 1024 * 1024;
    expect(MAX_BATCH_EXTRACT_BYTES).toBeLessThan(workerBytes / 4);
  });
});

describe('ZipHandler batched extraction', () => {
  it('extracts every binary across multiple batches when the batch budget is tiny', async () => {
    const spill = makeSpillDir();
    const zip = buildBinaryZip({
      'a.png': 4096,
      'b.png': 4096,
      'c.png': 4096,
      'd.png': 4096,
    });

    // Batch budget of 5KB forces ~4 passes; every entry must still land intact.
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024,
      1024 * 1024,
      5 * 1024
    );
    await handler.build(zip, true, new CardOption({}), spill);

    expect(handler.getFileNames().sort()).toEqual([
      'a.png',
      'b.png',
      'c.png',
      'd.png',
    ]);
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png']) {
      const entry = handler.files.find((f) => f.name === name);
      expect(Buffer.from(entry!.contents as Buffer)).toEqual(
        Buffer.alloc(4096, 1)
      );
    }
  });

  it('batches stored entries that declare an inflated size of 0 by their copied size', async () => {
    const image = Buffer.alloc(4096, 1);
    const zip = storedZipOfSharedRecord(
      image,
      Array.from({ length: 4 }, (_, index) => ({
        name: `img-${index}.png`,
        size: image.length,
        originalSize: 0,
      }))
    );
    fflateReads.acceptedBytes.length = 0;

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024,
      1024 * 1024,
      5 * 1024
    );
    await handler.build(zip, true, new CardOption({}), makeSpillDir());

    expect(handler.getFileNames()).toHaveLength(4);
    expect(fflateReads.acceptedBytes).toEqual([4096, 4096, 4096, 4096]);
  });

  it('inflates each entry once when entries share a name across batches', async () => {
    const image = Buffer.alloc(4096, 1);
    const zip = storedZipOfSharedRecord(
      image,
      Array.from({ length: 4 }, () => ({
        name: 'img.png',
        size: image.length,
        originalSize: image.length,
      }))
    );
    fflateReads.acceptedBytes.length = 0;

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024,
      1024 * 1024,
      5 * 1024
    );
    await handler.build(zip, true, new CardOption({}), makeSpillDir());

    expect(fflateReads.acceptedBytes).toEqual([4096, 4096, 4096, 4096]);
  });

  it('records the declared size on spilled entries so length reads need no disk hit', async () => {
    const spill = makeSpillDir();
    const zip = buildBinaryZip({ 'img.png': 2048 });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, true, new CardOption({}), spill);

    const entry = handler.files.find((f) => f.name === 'img.png');
    expect(entry?.size).toBe(2048);
  });

  it('aborts a bomb at the census with nothing inflated and nothing spilled', async () => {
    const spill = makeSpillDir();
    const highlyCompressible = 'a'.repeat(64 * 1024);
    const zip = buildZip({ 'bomb.html': highlyCompressible });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      8 * 1024 * 1024,
      16 * 1024
    );
    await expect(
      handler.build(zip, true, new CardOption({}), spill)
    ).rejects.toThrow(/decompresses to over/);

    expect(handler.files).toHaveLength(0);
    expect(fs.readdirSync(spill)).toHaveLength(0);
  });

  it('still recurses into nested zips arriving through a binary batch', async () => {
    const spill = makeSpillDir();
    const inner = buildZip({ 'inner.html': '<p>nested deck</p>' });
    const outer = zipSync(
      { 'nested.zip': inner, 'top.html': strToU8('<p>top</p>') },
      { level: 0 }
    );

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(outer, true, new CardOption({}), spill);

    const names = handler.getFileNames();
    expect(names).toContain('top.html');
    expect(names).toContain('inner.html');
  });
});

describe('ZipHandler disk spill', () => {
  it('spills binary entries to the workspace and reads them back lazily', async () => {
    const spill = makeSpillDir();
    const zip = buildBinaryZip({ 'img.png': 2048 });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, true, new CardOption({}), spill);

    // The bytes live on disk, not in the in-memory entry's own storage.
    expect(fs.existsSync(path.join(spill, 'img.png'))).toBe(true);
    const entry = handler.files.find((f) => f.name === 'img.png');
    expect(entry).toBeDefined();
    expect(Buffer.from(entry!.contents as Buffer)).toEqual(
      Buffer.alloc(2048, 1)
    );
  });

  it('does not count spilled binary bytes toward the in-memory cap', async () => {
    const spill = makeSpillDir();
    // 8 KB of images with a tiny 1 KB in-memory cap: must NOT throw, because
    // the images go to disk instead of memory.
    const zip = buildBinaryZip({ 'a.png': 4096, 'b.png': 4096 });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024
    );
    await handler.build(zip, true, new CardOption({}), spill);

    expect(handler.getFileNames()).toEqual(
      expect.arrayContaining(['a.png', 'b.png'])
    );
  });

  it('keeps html in memory as a decoded string, not a disk path', async () => {
    const spill = makeSpillDir();
    const zip = buildZip({ 'page.html': '<p>real deck</p>' });

    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    await handler.build(zip, true, new CardOption({}), spill);

    const entry = handler.files.find((f) => f.name === 'page.html');
    expect(entry?.contents).toBe('<p>real deck</p>');
    expect(fs.existsSync(path.join(spill, 'page.html'))).toBe(false);
  });
});

describe('ZipHandler incomplete archives (#4028)', () => {
  // A file grabbed mid-download or mid-sync ends before its central
  // directory, so fflate throws code 13 and the bsdtar fallback runs.
  function truncated(zip: Uint8Array): Uint8Array {
    return zip.slice(0, zip.length - 30);
  }

  beforeEach(() => {
    mockedFallback.mockReset();
  });

  it('tells the user the zip is incomplete when nothing can be recovered', async () => {
    mockedFallback.mockResolvedValue([]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toThrow(INCOMPLETE_ZIP_MESSAGE);
  });

  it('still reports incomplete when the fallback recovers a nested zip that is also truncated', async () => {
    mockedFallback.mockResolvedValueOnce([
      {
        name: 'ExportBlock-abc-Part-1.zip',
        contents: truncated(buildZip({ 'Inner Page.html': '<p>lost</p>' })),
      },
    ]);
    // The recovered nested zip fails its own unzip and re-enters the
    // fallback, which recovers nothing further from the stump.
    mockedFallback.mockResolvedValueOnce([]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toThrow(INCOMPLETE_ZIP_MESSAGE);
  });

  it('recurses into a complete nested zip the fallback recovered', async () => {
    const inner = buildZip({ 'Recovered Page.html': '<p>saved</p>' });
    mockedFallback.mockResolvedValue([
      { name: 'ExportBlock-abc-Part-1.zip', contents: inner },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toContain('Recovered Page.html');
  });

  it('skips a recovered nested zip that holds more entries than the cap', async () => {
    const crowded = buildZip({
      'page-0.html': '<p>0</p>',
      'page-1.html': '<p>1</p>',
      'page-2.html': '<p>2</p>',
    });
    mockedFallback.mockResolvedValue([
      {
        name: 'ExportBlock-abc-Part-1.zip',
        contents: crowded,
      },
      { name: 'Top Page.html', contents: '<p>top</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      2
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toEqual(['Top Page.html']);
  });

  it('counts recovered text against the upload memory budget', async () => {
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: 'x'.repeat(4096) },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      2 * 1024
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toMatchObject({ name: 'ZipRecoveryTooLargeError' });
  });

  it('leaves a recovered file on disk until something reads it', async () => {
    const read = vi.fn(() => strToU8('png bytes'));
    const onDisk = { name: 'photo.png', size: 9 };
    Object.defineProperty(onDisk, 'contents', { enumerable: true, get: read });
    mockedFallback.mockResolvedValue([
      onDisk,
      { name: 'page.html', contents: '<p>recovered</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toEqual(['photo.png', 'page.html']);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads a recovered nested zip from disk once', async () => {
    const inner = buildZip({ 'Part.html': '<p>part</p>' });
    const read = vi.fn(() => inner);
    const onDisk = { name: 'Part-1.zip', size: inner.length };
    Object.defineProperty(onDisk, 'contents', { enumerable: true, get: read });
    mockedFallback.mockResolvedValue([onDisk]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toContain('Part.html');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shares one recovery budget across every archive in the upload', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'Part-1.zip', size: 100, contents: part },
        { name: 'big.bin', size: 900, contents: undefined },
      ])
      .mockResolvedValueOnce([{ name: 'kept.html', contents: '<p>kept</p>' }]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      10_000,
      5000
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback.mock.calls[0][2].maxBytes).toBe(5000);
    expect(mockedFallback.mock.calls[1][2].maxBytes).toBe(4000);
  });

  it('hands the entries left in the upload to each recovery', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'Part-1.zip', contents: part },
        { name: 'page.html', contents: '<p>kept</p>' },
      ])
      .mockResolvedValueOnce([{ name: 'kept.html', contents: '<p>kept</p>' }]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      5
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback.mock.calls[0][2].maxEntries).toBe(5);
    expect(mockedFallback.mock.calls[1][2].maxEntries).toBe(3);
  });

  it('charges the folders a recovery wrote to the entries seen, not to the file cap', async () => {
    mockedFallback.mockResolvedValue({
      files: [
        { name: 'a/page.html', contents: '<p>a</p>' },
        { name: 'b/page.html', contents: '<p>b</p>' },
      ],
      entries: 2,
      directories: 2,
    });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      2
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback.mock.calls[0][2]).toMatchObject({
      maxEntries: 2,
      maxTotalEntries: 4,
    });
    expect(handler.getFileNames()).toEqual(['a/page.html', 'b/page.html']);
    expect({
      entryCount: handler.entryCount,
      entriesSeen: handler.entriesSeen,
    }).toEqual({ entryCount: 2, entriesSeen: 4 });
  });

  it('refuses a recovery that finds more files than the entry cap', async () => {
    mockedFallback.mockResolvedValue([
      { name: 'a.html', contents: '<p>a</p>' },
      { name: 'b.html', contents: '<p>b</p>' },
      { name: 'c.html', contents: '<p>c</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      2
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toMatchObject({ name: 'ZipRecoveryTooLargeError' });
  });

  it('does not repeat a recovery after one is refused', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'page.html', contents: '<p>kept</p>' },
        { name: 'Part-1.zip', contents: part },
        { name: 'Part-2.zip', contents: part },
      ])
      .mockRejectedValueOnce(new ZipRecoveryTooLargeError());
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback).toHaveBeenCalledTimes(2);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('stops the whole file when a nested recovery is refused inside a zip that reads normally', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback.mockRejectedValueOnce(new ZipRecoveryTooLargeError());
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await expect(
      handler.build(
        zipSync({ 'page.html': strToU8('<p>outer</p>'), 'Part-1.zip': part }),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toMatchObject({ name: 'ZipRecoveryTooLargeError' });
  });

  it('says too large, not incomplete, when a refused recovery leaves nothing', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([{ name: 'Part-1.zip', contents: part }])
      .mockRejectedValueOnce(new ZipRecoveryTooLargeError());
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toMatchObject({ name: 'ZipRecoveryTooLargeError' });
  });

  it('skips nested recovery once the time budget is spent, and keeps what it has', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    const upload = truncated(buildZip({ 'page.html': '<p>hi</p>' }));
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    mockedFallback.mockImplementationOnce(async () => {
      now.mockReturnValue(start + MAX_RECOVERY_MS);
      return [
        { name: 'page.html', contents: '<p>kept</p>' },
        { name: 'Part-1.zip', contents: part },
      ];
    });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(upload, false, new CardOption({}), makeSpillDir());
    now.mockRestore();

    expect(mockedFallback).toHaveBeenCalledTimes(1);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('says the upload is too large when the first recovery has no budget left', async () => {
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      10_000,
      0
    );

    await expect(
      handler.build(
        truncated(buildZip({ 'page.html': '<p>hi</p>' })),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toMatchObject({ name: 'ZipRecoveryTooLargeError' });
    expect(mockedFallback).not.toHaveBeenCalled();
  });

  it('charges every entry a recovery wrote, so nested parts of bare links run out of budget', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'page.html', contents: '<p>kept</p>' },
        { name: 'Part-1.zip', contents: part },
        { name: 'Part-2.zip', contents: part },
        { name: 'Part-3.zip', contents: part },
      ])
      .mockResolvedValue({ files: [], entries: 8, directories: 0 });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      12
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback).toHaveBeenCalledTimes(2);
    expect(handler.entryCount).toBe(12);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('charges every folder a recovery wrote, so nested parts of bare folders run out of budget', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'page.html', contents: '<p>kept</p>' },
        { name: 'Part-1.zip', contents: part },
        { name: 'Part-2.zip', contents: part },
        { name: 'Part-3.zip', contents: part },
      ])
      .mockResolvedValue({ files: [], entries: 0, directories: 44 });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      12
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback).toHaveBeenCalledTimes(2);
    expect(handler.entryCount).toBe(4);
    expect(handler.entriesSeen).toBe(48);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('charges at least one entry per recovered file when the entry count reports fewer', async () => {
    mockedFallback.mockResolvedValue({
      files: [
        { name: 'a.html', contents: '<p>a</p>' },
        { name: 'b.html', contents: '<p>b</p>' },
        { name: 'c.html', contents: '<p>c</p>' },
      ],
      entries: 1,
      directories: 0,
    });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.entryCount).toBe(3);
  });

  it('spends the recovery budget when an extraction fails for any reason', async () => {
    const part = truncated(buildZip({ 'Part.html': '<p>part</p>' }));
    mockedFallback
      .mockResolvedValueOnce([
        { name: 'page.html', contents: '<p>kept</p>' },
        { name: 'Part-1.zip', contents: part },
        { name: 'Part-2.zip', contents: part },
      ])
      .mockRejectedValueOnce(
        Object.assign(new Error('scandir failed'), { code: 'EACCES' })
      )
      .mockResolvedValue([{ name: 'late.html', contents: '<p>late</p>' }]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback).toHaveBeenCalledTimes(2);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('keeps directly recovered supported files without throwing', async () => {
    mockedFallback.mockResolvedValue([
      {
        name: 'Private & Shared/Page abc.html',
        contents: strToU8('<p>recovered</p>'),
      },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      truncated(buildZip({ 'page.html': '<p>hi</p>' })),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toEqual(
      expect.arrayContaining(['Private & Shared/Page abc.html'])
    );
  });
});

describe('ZipHandler damaged archives', () => {
  // The zip's index is intact but an entry's compressed data is not, so
  // fflate reads the census and then throws an inflate error mid-pass.
  function dataStart(zip: Uint8Array, name: string): number {
    const nameBytes = strToU8(name);
    for (let i = 0; i + 30 < zip.length; i++) {
      const isLocalHeader =
        zip[i] === 0x50 &&
        zip[i + 1] === 0x4b &&
        zip[i + 2] === 0x03 &&
        zip[i + 3] === 0x04;
      const nameLength = zip[i + 26] | (zip[i + 27] << 8);
      const extraLength = zip[i + 28] | (zip[i + 29] << 8);
      const nameMatches =
        nameLength === nameBytes.length &&
        nameBytes.every((byte, j) => zip[i + 30 + j] === byte);
      if (isLocalHeader && nameMatches) {
        return i + 30 + nameLength + extraLength;
      }
    }
    throw new Error(`no local header for ${name}`);
  }

  function damaged(
    zip: Uint8Array,
    name: string,
    offset: number,
    value: number
  ): Uint8Array {
    const copy = zip.slice();
    copy[dataStart(zip, name) + offset] = value;
    return copy;
  }

  const longPage = '<p>' + 'flashcard '.repeat(400) + '</p>';

  beforeEach(() => {
    mockedFallback.mockReset();
  });

  it.each([
    ['an invalid block type', 0, 0xff],
    ['an early end of stream', 1, 0xff],
    ['an invalid length', 2, 0x00],
  ])(
    'says the zip is damaged, not the unzip error, for %s',
    async (_label, offset, value) => {
      mockedFallback.mockResolvedValue([]);
      const zip = zipSync({ 'page.html': strToU8(longPage) }, { level: 9 });
      const handler = new ZipHandler(
        { anonymous: true },
        unlimitedZipPhotoReads(),
        10
      );

      const failure = handler.build(
        damaged(zip, 'page.html', offset, value),
        false,
        new CardOption({}),
        makeSpillDir()
      );

      await expect(failure).rejects.toThrow(DAMAGED_ZIP_MESSAGE);
      await expect(failure).rejects.toMatchObject({
        name: 'IncompleteZipError',
      });
    }
  );

  it('keeps what the fallback recovers, without the entries read before the damage', async () => {
    const zip = zipSync(
      {
        'page.html': strToU8('<p>intact</p>'),
        'picture.png': strToU8(longPage),
      },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: '<p>intact</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      damaged(zip, 'picture.png', 0, 0xff),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback).toHaveBeenCalledTimes(1);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('recounts a damaged archive from what recovery finds, so an archive at the entry cap still recovers', async () => {
    const zip = zipSync(
      {
        'page.html': strToU8('<p>intact</p>'),
        'picture.png': strToU8(longPage),
      },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: '<p>intact</p>' },
      { name: 'picture.png', size: longPage.length },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      MAX_BATCH_EXTRACT_BYTES,
      2
    );

    await handler.build(
      damaged(zip, 'picture.png', 0, 0xff),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(mockedFallback.mock.calls[0][2].maxEntries).toBe(2);
    expect(handler.getFileNames()).toEqual(['page.html', 'picture.png']);
  });

  it('keeps counting files a failed pass spilled, so damaged nested zips cannot each spill up to the cap', async () => {
    const maxEntries = 40;
    const damagedPart = (part: number) => {
      const pictures: Record<string, Uint8Array> = {};
      for (let n = 0; n < 19; n++) {
        pictures[`part-${part}/picture-${n}.png`] = strToU8(`png ${n}`);
      }
      pictures['last.png'] = strToU8(longPage);
      return damaged(zipSync(pictures, { level: 9 }), 'last.png', 0, 0xff);
    };
    const parts = Array.from({ length: 19 }, (_, part) => ({
      name: `Part-${part}.zip`,
      contents: damagedPart(part),
    }));
    mockedFallback
      .mockResolvedValueOnce([
        ...parts,
        { name: 'page.html', contents: '<p>kept</p>' },
      ])
      .mockResolvedValue([]);
    const spillDir = makeSpillDir();
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      100,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      1,
      maxEntries
    );

    await handler.build(
      zipSync({ 'page.html': strToU8('<p>hi</p>') }).slice(0, -30),
      false,
      new CardOption({}),
      spillDir
    );

    const spilled = fs
      .readdirSync(spillDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile());
    expect(spilled.length).toBeLessThanOrEqual(4 * maxEntries);
  });

  it('marks the upload as partly recovered for damaged data and for a cut-off zip', async () => {
    const zip = zipSync(
      {
        'page.html': strToU8('<p>intact</p>'),
        'picture.png': strToU8(longPage),
      },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: '<p>intact</p>' },
    ]);
    const damagedUpload = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );
    const cutOffUpload = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await damagedUpload.build(
      damaged(zip, 'picture.png', 0, 0xff),
      false,
      new CardOption({}),
      makeSpillDir()
    );
    await cutOffUpload.build(
      zip.slice(0, zip.length - 30),
      false,
      new CardOption({}),
      makeSpillDir()
    );

    expect(damagedUpload.recoveredBrokenArchive).toBe(true);
    expect(cutOffUpload.recoveredBrokenArchive).toBe(true);
  });

  it('keeps the outer pages when a nested zip is damaged and nothing in it can be recovered', async () => {
    const inner = damaged(
      zipSync({ 'inner.html': strToU8(longPage) }, { level: 9 }),
      'inner.html',
      0,
      0xff
    );
    const outer = zipSync({
      'page.html': strToU8('<p>outer</p>'),
      'part.zip': inner,
    });
    mockedFallback.mockResolvedValue([]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(outer, false, new CardOption({}), makeSpillDir());

    expect(mockedFallback).toHaveBeenCalledTimes(1);
    expect(mockedFallback.mock.calls[0][0]).toEqual(inner);
    expect(handler.getFileNames()).toEqual(['page.html']);
  });

  it('says the zip is damaged when its only content is a damaged nested zip', async () => {
    const inner = damaged(
      zipSync({ 'inner.html': strToU8(longPage) }, { level: 9 }),
      'inner.html',
      0,
      0xff
    );
    mockedFallback.mockResolvedValue([]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await expect(
      handler.build(
        zipSync({ 'part.zip': inner }),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toThrow(DAMAGED_ZIP_MESSAGE);
  });

  it('does not let the fallback open more nested zips than the limit allows', async () => {
    const part = zipSync({ 'part.html': strToU8('<p>part</p>') });
    const zip = zipSync(
      { 'a-part.zip': part, 'z-notes.pdf': strToU8(longPage) },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([{ name: 'a-part.zip', contents: part }]);
    // One entry per batch, so the part opens before the damaged entry inflates.
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      2,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      1
    );

    await expect(
      handler.build(
        damaged(zip, 'z-notes.pdf', 0, 0xff),
        false,
        new CardOption({}),
        makeSpillDir()
      )
    ).rejects.toThrow(DAMAGED_ZIP_MESSAGE);
    expect(handler.zipFileCount).toBe(2);
  });

  it('keeps the photo text an image quiz already read when a later entry is damaged', async () => {
    const zip = zipSync(
      { 'photo.png': strToU8('png bytes'), 'notes.pdf': strToU8(longPage) },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: '<p>recovered</p>' },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      damaged(zip, 'notes.pdf', 0, 0xff),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const names = handler.getFileNames();
    expect(names).toEqual([
      'page.html',
      expect.stringMatching(/^ocr-.+\.html$/),
    ]);
    expect(handler.files[1].contents).toContain('<p>read from the photo</p>');
  });

  it('builds the image quiz from the photo text when the fallback recovers only photos', async () => {
    const zip = zipSync(
      { 'photo.png': strToU8('png bytes'), 'notes.pdf': strToU8(longPage) },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'photo.png', contents: strToU8('png bytes') },
    ]);
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      damaged(zip, 'notes.pdf', 0, 0xff),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    expect(handler.getFileNames()).toEqual([
      'photo.png',
      expect.stringMatching(/^ocr-.+\.html$/),
    ]);
  });

  it("writes a nested zip's photo text once, not again for the zip around it", async () => {
    const inner = zipSync({ 'photo.png': strToU8('png bytes') });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      zipSync({ 'part.zip': inner }),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const ocrFiles = handler.files.filter((f) => f.name.startsWith('ocr-'));
    expect(ocrFiles).toHaveLength(1);
    expect(ocrFiles[0].contents).toContain('<p>read from the photo</p>');
  });

  it("keeps a nested zip's photo text when the zip around it is damaged later", async () => {
    const part = zipSync({ 'inner-photo.png': strToU8('inner png bytes') });
    const zip = zipSync(
      {
        'photo.png': strToU8('png bytes'),
        'a-part.zip': part,
        'z-notes.pdf': strToU8(longPage),
      },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([{ name: 'a-part.zip', contents: part }]);
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    // One entry per batch, so the part opens before the damaged entry inflates.
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      MAX_IN_MEMORY_BYTES,
      MAX_EXTRACTED_BYTES,
      1
    );

    await handler.build(
      damaged(zip, 'z-notes.pdf', 0, 0xff),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const ocrFiles = handler.files.filter((f) => f.name.startsWith('ocr-'));
    expect(ocrFiles).toHaveLength(1);
    expect(convert).toHaveBeenCalledTimes(2);
    expect(
      String(ocrFiles[0].contents).split('<p>read from the photo</p>')
    ).toHaveLength(3);
  });

  it('reads two entries holding the same photo twice, as before', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      zipSync({
        'front.png': strToU8('same png bytes'),
        'copy.png': strToU8('same png bytes'),
      }),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const ocrFiles = handler.files.filter((f) => f.name.startsWith('ocr-'));
    expect(convert).toHaveBeenCalledTimes(2);
    expect(ocrFiles).toHaveLength(1);
    expect(
      String(ocrFiles[0].contents).split('<p>read from the photo</p>')
    ).toHaveLength(3);
  });

  it.each([
    [
      'a photo and the same photo in a nested zip',
      {
        'photo.png': strToU8('same png bytes'),
        'part.zip': zipSync({ 'photo.png': strToU8('same png bytes') }),
      },
    ],
    [
      'two copies of the same nested zip',
      {
        'part-1.zip': zipSync({ 'photo.png': strToU8('same png bytes') }),
        'part-2.zip': zipSync({ 'photo.png': strToU8('same png bytes') }),
      },
    ],
  ])('reads %s twice, as before', async (_label, entries) => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10
    );

    await handler.build(
      zipSync(entries),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const ocrFiles = handler.files.filter((f) => f.name.startsWith('ocr-'));
    expect(convert).toHaveBeenCalledTimes(2);
    expect(
      String(ocrFiles[0].contents).split('<p>read from the photo</p>')
    ).toHaveLength(3);
  });

  it('still throws an error that is not a damaged zip as it is', async () => {
    const zip = zipSync({ 'page.html': strToU8(longPage) }, { level: 9 });
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(),
      10,
      1024 * 1024,
      10
    );

    await expect(
      handler.build(zip, false, new CardOption({}), makeSpillDir())
    ).rejects.toThrow('decompresses to over');
    expect(mockedFallback).not.toHaveBeenCalled();
  });

  function damagedPartsWithUnreadPhotos(parts: number, photoBytes: number) {
    const entries: Record<string, Uint8Array> = {};
    for (let part = 1; part <= parts; part += 1) {
      const inner = zipSync(
        {
          'photo.png': new Uint8Array(photoBytes).fill(part),
          'z-notes.pdf': strToU8(longPage),
        },
        { level: 9 }
      );
      entries[`part-${part}.zip`] = damaged(inner, 'z-notes.pdf', 0, 0xff);
    }
    return zipSync(entries, { level: 0 });
  }

  it('keeps charging unread photos held in memory after a damaged nested zip is read again', async () => {
    mockedFallback.mockResolvedValue([]);
    const handler = new ZipHandler(
      { anonymous: true },
      zipPhotoReadsCappedAt({ perZip: 0, perMonth: 10 }),
      10,
      100
    );

    await expect(
      handler.build(
        damagedPartsWithUnreadPhotos(2, 60),
        true,
        new CardOption({ 'image-quiz-html-to-anki': 'true' })
      )
    ).rejects.toMatchObject({ name: 'ZipTextTooLargeError' });
  });

  it('writes unread photos to disk so damaged nested zips cannot pile them up in memory', async () => {
    mockedFallback.mockResolvedValue([]);
    const spillDir = makeSpillDir();
    const handler = new ZipHandler(
      { anonymous: true },
      zipPhotoReadsCappedAt({ perZip: 0, perMonth: 10 }),
      10,
      100
    );

    await handler.build(
      damagedPartsWithUnreadPhotos(3, 60),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      spillDir
    );

    const kept = handler.files.filter((f) => /^ocr-.+\.png$/.test(f.name));
    expect(kept).toHaveLength(3);
    for (const image of kept) {
      expect(fs.existsSync(path.join(spillDir, image.name))).toBe(true);
      expect(Buffer.from(image.contents as Uint8Array)).toHaveLength(60);
    }
  });

  it('keeps a photo left unread by the cap once when a later entry is damaged', async () => {
    const zip = zipSync(
      { 'photo.png': strToU8('png bytes'), 'notes.pdf': strToU8(longPage) },
      { level: 9 }
    );
    mockedFallback.mockResolvedValue([
      { name: 'page.html', contents: '<p>recovered</p>' },
    ]);
    const photoReads = zipPhotoReadsCappedAt({ perZip: 0, perMonth: 10 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(
      damaged(zip, 'notes.pdf', 0, 0xff),
      true,
      new CardOption({ 'image-quiz-html-to-anki': 'true' }),
      makeSpillDir()
    );

    const images = handler.files.filter((f) => f.name.endsWith('.png'));
    expect(images).toHaveLength(1);
    expect(photoReads.notice()).toEqual({
      limit: 'zip',
      read: 0,
      notRead: 1,
      cap: 0,
    });
  });
});

describe('ZipHandler photo read caps', () => {
  const quizSettings = () =>
    new CardOption({ 'image-quiz-html-to-anki': 'true' });

  const threePhotos = () =>
    zipSync({
      'quiz-1.png': strToU8('png one'),
      'quiz-2.png': strToU8('png two'),
      'quiz-3.jpg': strToU8('jpg three'),
    });

  function quizPage(handler: ZipHandler): string {
    const page = handler.files.find(
      (f) => f.name.startsWith('ocr-') && f.name.endsWith('.html')
    );
    return String(page?.contents);
  }

  function unreadImageNames(handler: ZipHandler): string[] {
    return handler.files
      .map((f) => f.name)
      .filter((name) => /^ocr-.+\.(png|jpg)$/.test(name));
  }

  it('reads each photo without a charge, recorded against the uploader', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const owner = { userId: null, anonymousPassId: 31, requestId: 'req-9' };
    const handler = new ZipHandler(
      { anonymous: true },
      unlimitedZipPhotoReads(owner),
      10
    );

    await handler.build(
      zipSync({ 'quiz-1.png': strToU8('png one') }),
      true,
      quizSettings(),
      makeSpillDir()
    );

    expect(convert).toHaveBeenCalledTimes(1);
    expect(convert.mock.calls[0][1]).toEqual({
      uncharged: true,
      surface: 'zip_image_quiz',
      userId: null,
      anonymousPassId: 31,
      requestId: 'req-9',
    });
  });

  it.each([
    ['a free uploader with the image quiz on', false, quizSettings],
    [
      'a paying uploader with the image quiz off',
      true,
      () => new CardOption({ 'image-quiz-html-to-anki': 'false' }),
    ],
  ])('takes no photo read for %s', async (_who, paying, settings) => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const photoReads = zipPhotoReadsCappedAt({ perZip: 1, perMonth: 10 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(threePhotos(), paying, settings(), makeSpillDir());

    expect(convert).not.toHaveBeenCalled();
    expect(handler.keptUnreadPhotos).toBe(false);
    expect(photoReads.notice()).toBeNull();
  });

  it('keeps the photos past the per-zip cap in the deck as plain images', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const photoReads = zipPhotoReadsCappedAt({ perZip: 1, perMonth: 10 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(threePhotos(), true, quizSettings(), makeSpillDir());

    expect(convert).toHaveBeenCalledTimes(1);
    const page = quizPage(handler);
    expect(page.split('<p>read from the photo</p>')).toHaveLength(2);
    const unread = unreadImageNames(handler);
    expect(unread).toHaveLength(2);
    for (const name of unread) {
      expect(page).toContain(`<img src="${name}">`);
    }
    expect(unread.map((name) => name.split('.').pop()).sort()).toEqual([
      'jpg',
      'png',
    ]);
    const kept = handler.files.filter((f) => unread.includes(f.name));
    expect(
      kept.map((f) => Buffer.from(f.contents as Uint8Array).toString()).sort()
    ).toEqual(['jpg three', 'png two']);
    expect(photoReads.notice()).toEqual({
      limit: 'zip',
      read: 1,
      notRead: 2,
      cap: 1,
    });
  });

  it('stops reading once the month cap is reached', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const photoReads = zipPhotoReadsCappedAt({ perZip: 10, perMonth: 10 }, 9);
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(threePhotos(), true, quizSettings(), makeSpillDir());

    expect(convert).toHaveBeenCalledTimes(1);
    expect(unreadImageNames(handler)).toHaveLength(2);
    expect(photoReads.notice()).toEqual({
      limit: 'month',
      read: 1,
      notRead: 2,
      cap: 10,
    });
  });

  it('counts photos in a nested zip against the same per-zip cap', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockClear();
    const photoReads = zipPhotoReadsCappedAt({ perZip: 1, perMonth: 10 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(
      zipSync({
        'quiz-1.png': strToU8('png one'),
        'part.zip': zipSync({ 'quiz-2.png': strToU8('png two') }),
      }),
      true,
      quizSettings(),
      makeSpillDir()
    );

    expect(convert).toHaveBeenCalledTimes(1);
    expect(unreadImageNames(handler)).toHaveLength(1);
    expect(photoReads.notice()?.notRead).toBe(1);
  });

  it('keeps the read counted when a photo read fails without the API refusing it', async () => {
    const convert = vi.mocked(convertImageToHTML);
    convert.mockRejectedValueOnce(new Error('answer could not be read'));
    const photoReads = zipPhotoReadsCappedAt({ perZip: 10, perMonth: 1 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await expect(
      handler.build(
        zipSync({ 'quiz-1.png': strToU8('png one') }),
        true,
        quizSettings(),
        makeSpillDir()
      )
    ).rejects.toThrow('answer could not be read');
    expect(await photoReads.take()).toBeNull();
  });

  it('gives no notice when every photo is read', async () => {
    const photoReads = zipPhotoReadsCappedAt({ perZip: 3, perMonth: 10 });
    const handler = new ZipHandler({ anonymous: true }, photoReads, 10);

    await handler.build(threePhotos(), true, quizSettings(), makeSpillDir());

    expect(unreadImageNames(handler)).toEqual([]);
    expect(photoReads.notice()).toBeNull();
  });
});
