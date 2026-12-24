import zlib from 'zlib';
import { strToU8, zipSync } from 'fflate';

import {
  lastZipEntryNamed,
  walkZipDirectory,
  zipDirectoryRecords,
  type ZipDirectoryRecord,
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

describe('zipDirectoryRecords', () => {
  it('gives each entry its method and where its data starts', () => {
    const zip = zipOfMembers([
      { name: 'a.txt', data: Buffer.from('first') },
      { name: 'b.txt', data: Buffer.from('second entry') },
    ]);

    const records = zipDirectoryRecords(zip);

    expect(records).not.toBe('unreadable');
    const [first, second] = records as ZipDirectoryRecord[];
    expect(first).toMatchObject({
      name: 'a.txt',
      method: 8,
      encrypted: false,
      originalSize: 5,
    });
    expect(second.name).toBe('b.txt');
    expect(
      zlib
        .inflateRawSync(
          zip.subarray(
            second.dataStart,
            second.dataStart + second.compressedSize
          )
        )
        .toString()
    ).toBe('second entry');
  });

  it('calls an entry whose data runs past the end of the file unreadable', () => {
    const page = Buffer.from('page');
    const zip = storedZipOfSharedRecord(page, [
      { name: 'a.txt', size: 1_000_000, originalSize: 1_000_000 },
    ]);

    expect(zipDirectoryRecords(zip)).toBe('unreadable');
  });

  it.each([
    ['noise ending in a zip end record', () => noiseWithZipEnd(1_000_000)],
    [
      'an end record declaring far more entries than the file holds',
      () => zipDeclaringMoreEntriesThanItHolds(4_000_000_000),
    ],
  ])('calls %s unreadable', (_kind, build) => {
    expect(zipDirectoryRecords(build())).toBe('unreadable');
  });
});
