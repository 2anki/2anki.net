import { strToU8, zipSync } from 'fflate';

import {
  lastZipEntryNamed,
  readZipDirectory,
  walkZipDirectory,
} from './walkZipDirectory';
import {
  noiseWithZipEnd,
  storedZipOfSharedRecord,
  zipDeclaringMoreEntriesThanItHolds,
  zipOfMembers,
} from '../../test/fakes/unusualZips';
import { fastestRunMs } from '../../test/fastestRunMs';

function sampleZip(): Buffer {
  return Buffer.from(
    zipSync({
      'a.txt': strToU8('first'),
      'b.txt': strToU8('second entry'),
      'c.txt': strToU8('third'),
    })
  );
}

describe('walkZipDirectory', () => {
  it('visits every entry with its declared sizes', () => {
    const seen: string[] = [];

    const walk = walkZipDirectory(sampleZip(), (entry) => {
      seen.push(`${entry.name}:${entry.originalSize}`);
      return 'continue';
    });

    expect(walk).toBe('complete');
    expect(seen).toEqual(['a.txt:5', 'b.txt:12', 'c.txt:5']);
  });

  it('stops at the entry the caller was looking for', () => {
    const seen: string[] = [];

    const walk = walkZipDirectory(sampleZip(), (entry) => {
      seen.push(entry.name);
      return entry.name === 'b.txt' ? 'stop' : 'continue';
    });

    expect(walk).toBe('stopped');
    expect(seen).toEqual(['a.txt', 'b.txt']);
  });

  it('reads a view of a slice without copying the rest of its buffer', () => {
    const zip = sampleZip();
    const padded = Buffer.concat([Buffer.alloc(7), zip]).subarray(7);
    const seen: string[] = [];

    walkZipDirectory(padded, (entry) => {
      seen.push(entry.name);
      return 'continue';
    });

    expect(seen).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('gives up within milliseconds on a file that declares far more entries than it holds', async () => {
    const lying = zipDeclaringMoreEntriesThanItHolds(4_000_000_000);

    const walk = walkZipDirectory(lying, () => 'continue');

    expect(walk).toBe('unreadable');
    expect(
      await fastestRunMs(() => walkZipDirectory(lying, () => 'continue'))
    ).toBeLessThan(50);
  });

  it('calls bytes that are not a zip unreadable', () => {
    expect(walkZipDirectory(Buffer.from('not a zip'), () => 'continue')).toBe(
      'unreadable'
    );
  });
});

describe('lastZipEntryNamed', () => {
  it('takes the last of two entries with the same name, as the converter does', () => {
    const zip = zipOfMembers([
      { name: 'word/document.xml', data: Buffer.from('first') },
      { name: 'word/document.xml', data: Buffer.from('the second one') },
    ]);

    expect(lastZipEntryNamed(zip, 'word/document.xml')).toMatchObject({
      originalSize: 14,
    });
  });

  it('has no entry for a name the zip does not hold', () => {
    expect(lastZipEntryNamed(sampleZip(), 'word/document.xml')).toBeNull();
  });

  it.each([
    ['noise ending in a zip end record', () => noiseWithZipEnd(1_000_000)],
    [
      'an end record declaring far more entries than the file holds',
      () => zipDeclaringMoreEntriesThanItHolds(4_000_000_000),
    ],
  ])('calls %s unreadable', (_kind, build) => {
    expect(lastZipEntryNamed(build(), 'word/document.xml')).toBe('unreadable');
  });
});

describe('readZipDirectory', () => {
  it('lists every entry with its compression and local header, in directory order', () => {
    const zip = Buffer.from(
      zipSync({
        'a.txt': strToU8('first'),
        'b.txt': [strToU8('stored'), { level: 0 }],
      })
    );

    const records = readZipDirectory(zip);

    expect(records).toEqual([
      expect.objectContaining({
        name: 'a.txt',
        originalSize: 5,
        compression: 8,
        localHeaderOffset: 0,
      }),
      expect.objectContaining({
        name: 'b.txt',
        compressedSize: 6,
        originalSize: 6,
        compression: 0,
      }),
    ]);
  });

  it('reads a zip64 directory', () => {
    const page = Buffer.from('<p>page</p>');
    const entries = Array.from({ length: 0x10000 + 1 }, (_, index) => ({
      name: `page-${index}.html`,
      size: page.length,
      originalSize: page.length,
    }));

    const records = readZipDirectory(storedZipOfSharedRecord(page, entries));

    expect(records !== 'unreadable' && records.length).toBe(0x10000 + 1);
    expect(
      records !== 'unreadable' && records[records.length - 1]
    ).toMatchObject({
      name: 'page-65536.html',
      compressedSize: page.length,
      localHeaderOffset: 0,
    });
  });

  it('reads a view of a slice without copying the rest of its buffer', () => {
    const padded = Buffer.concat([Buffer.alloc(7), sampleZip()]).subarray(7);

    const records = readZipDirectory(padded);

    expect(records !== 'unreadable' && records.map((r) => r.name)).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
    ]);
  });

  it('has no entries for an empty zip', () => {
    expect(readZipDirectory(Buffer.from(zipSync({})))).toEqual([]);
  });

  it.each([
    ['bytes that are not a zip', () => Buffer.from('not a zip')],
    ['noise ending in a zip end record', () => noiseWithZipEnd(1_000_000)],
    [
      'an end record declaring far more entries than the file holds',
      () => zipDeclaringMoreEntriesThanItHolds(4_000_000_000),
    ],
  ])('calls %s unreadable', (_kind, build) => {
    expect(readZipDirectory(build())).toBe('unreadable');
  });
});
