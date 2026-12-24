import { strToU8, zipSync } from 'fflate';

import {
  INFLATE_INPUT_CHUNK_BYTES,
  inflateZipEntryCapped,
} from './inflateZipEntryCapped';
import { readZipDirectory, type ZipDirectoryRecord } from './walkZipDirectory';
import { zipDeclaringInflatedSize } from '../../test/fakes/zipsUnderstatingTheirSize';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';

const MAX_DEFLATE_EXPANSION = 1032;
const CAP = 256 * 1024;

function onlyRecord(zip: Buffer): ZipDirectoryRecord {
  const records = readZipDirectory(zip);
  if (records === 'unreadable') throw new Error('fixture is unreadable');
  return records[0];
}

describe('inflateZipEntryCapped', () => {
  it('returns the inflated bytes of an entry under the cap', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('hello notes') }));

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome).toBe('read');
    expect(read.outcome === 'read' && Buffer.from(read.bytes).toString()).toBe(
      'hello notes'
    );
  });

  it('stops inflating soon after the cap whatever size the entry declares', () => {
    const inflatedSize = 64 * CAP;
    const zip = zipDeclaringInflatedSize(
      { 'bomb.html': new Uint8Array(inflatedSize) },
      10
    );

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome).toBe('over_cap');
    expect(read.producedBytes).toBeGreaterThan(CAP);
    expect(read.producedBytes).toBeLessThanOrEqual(
      CAP + INFLATE_INPUT_CHUNK_BYTES * MAX_DEFLATE_EXPANSION
    );
    expect(read.producedBytes).toBeLessThan(inflatedSize / 4);
  });

  it('refuses a stored entry whose copied bytes pass the cap', () => {
    const data = Buffer.alloc(CAP + 1, 0x61);
    const zip = storedZipOfSharedRecord(data, [
      { name: 'big.html', size: data.length, originalSize: 10 },
    ]);

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read).toEqual({ outcome: 'over_cap', producedBytes: CAP + 1 });
  });

  it('copies a stored entry by its compressed size, not its declared size', () => {
    const data = Buffer.from('stored notes');
    const zip = storedZipOfSharedRecord(data, [
      { name: 'a.md', size: data.length, originalSize: 1 },
    ]);

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome === 'read' && Buffer.from(read.bytes).toString()).toBe(
      'stored notes'
    );
  });

  it('calls an entry whose deflate data does not decode unreadable', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('x'.repeat(4096)) }));
    const record = onlyRecord(zip);
    const dataStart = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
    zip.fill(0xff, dataStart, dataStart + record.compressedSize);

    expect(inflateZipEntryCapped(zip, record, CAP).outcome).toBe('unreadable');
  });

  it('calls an entry whose local header lies past the end of the file unreadable', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('notes') }));
    const record = { ...onlyRecord(zip), localHeaderOffset: zip.length };

    expect(inflateZipEntryCapped(zip, record, CAP)).toEqual({
      outcome: 'unreadable',
      producedBytes: 0,
    });
  });
});
