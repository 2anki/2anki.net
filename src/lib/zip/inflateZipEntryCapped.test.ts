import zlib from 'zlib';
import { strToU8, zipSync } from 'fflate';
import { vi } from 'vitest';

import {
  MAX_UNDECODABLE_ENTRIES,
  MIN_INFLATED_ENTRY_COST,
  inflateZipEntriesCapped,
  inflateZipEntryCapped,
  type InflateAllowance,
} from './inflateZipEntryCapped';
import { readZipDirectory, type ZipDirectoryRecord } from './walkZipDirectory';
import {
  zipDeclaringInflatedSize,
  zipWithUndecodableEntries,
} from '../../test/fakes/zipsUnderstatingTheirSize';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';

const CAP = 256 * 1024;

function onlyRecord(zip: Buffer): ZipDirectoryRecord {
  const records = readZipDirectory(zip);
  if (records === 'unreadable') throw new Error('fixture is unreadable');
  return records[0];
}

function asText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString();
}

class RecordingAllowance implements InflateAllowance {
  readonly charges: number[] = [];

  constructor(
    private remaining: number,
    private readonly perEntry: number
  ) {}

  get spent(): boolean {
    return this.remaining <= 0;
  }

  get entryLimit(): number {
    return Math.min(this.perEntry, this.remaining);
  }

  charge(cost: number): void {
    this.charges.push(cost);
    this.remaining -= cost;
  }
}

const isAnyName = () => true;

async function readAll(
  zip: Buffer,
  wanted: (name: string) => boolean,
  allowance: InflateAllowance,
  stopAfter = Infinity
) {
  const entries: [string, Uint8Array][] = [];
  const read = await inflateZipEntriesCapped(
    zip,
    wanted,
    allowance,
    async (name, bytes) => {
      entries.push([name, bytes]);
      return entries.length >= stopAfter ? 'stop' : 'continue';
    }
  );
  return { read, entries };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('inflateZipEntryCapped', () => {
  it('returns the inflated bytes of an entry under the cap', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('hello notes') }));

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome === 'read' && asText(read.bytes)).toBe('hello notes');
    expect(read.cost).toBe(MIN_INFLATED_ENTRY_COST);
  });

  it('copies a small result out of the inflate buffer', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('x') }));

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome === 'read' && read.bytes.buffer.byteLength).toBe(1);
  });

  it('stops at the cap and charges it, whatever size the entry declares', () => {
    const zip = zipDeclaringInflatedSize(
      { 'bomb.html': new Uint8Array(64 * CAP) },
      10
    );

    expect(inflateZipEntryCapped(zip, onlyRecord(zip), CAP)).toEqual({
      outcome: 'over_cap',
      cost: CAP,
    });
  });

  it('stops at the end of the deflate stream and charges input that runs past it', () => {
    const zip = Buffer.from(
      zipSync({
        'a.md': strToU8('hello notes'),
        'pad.bin': [new Uint8Array(4 * MIN_INFLATED_ENTRY_COST), { level: 0 }],
      })
    );
    const record = { ...onlyRecord(zip), compressedSize: zip.length };

    const read = inflateZipEntryCapped(zip, record, CAP);

    expect(read.outcome === 'read' && asText(read.bytes)).toBe('hello notes');
    expect(read.cost).toBe(zip.length - 30 - 'a.md'.length);
  });

  it('refuses an entry whose compressed bytes pass the cap without inflating it', () => {
    const inflateRaw = vi.spyOn(zlib, 'inflateRawSync');
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('x'.repeat(4096)) }));
    const record = onlyRecord(zip);

    const read = inflateZipEntryCapped(zip, record, record.compressedSize - 1);

    expect(read).toEqual({ outcome: 'over_cap', cost: record.compressedSize });
    expect(inflateRaw).not.toHaveBeenCalled();
  });

  it('refuses a stored entry whose copied bytes pass the cap', () => {
    const data = Buffer.alloc(CAP + 1, 0x61);
    const zip = storedZipOfSharedRecord(data, [
      { name: 'big.html', size: data.length, originalSize: 10 },
    ]);

    expect(inflateZipEntryCapped(zip, onlyRecord(zip), CAP)).toEqual({
      outcome: 'over_cap',
      cost: CAP + 1,
    });
  });

  it('copies a stored entry by its compressed size, not its declared size', () => {
    const data = Buffer.from('stored notes');
    const zip = storedZipOfSharedRecord(data, [
      { name: 'a.md', size: data.length, originalSize: 1 },
    ]);

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome === 'read' && asText(read.bytes)).toBe('stored notes');
  });

  it('charges an empty stored entry the minimum cost', () => {
    const zip = Buffer.from(
      zipSync({ 'a.html': [new Uint8Array(0), { level: 0 }] })
    );

    const read = inflateZipEntryCapped(zip, onlyRecord(zip), CAP);

    expect(read.outcome === 'read' && read.bytes.length).toBe(0);
    expect(read.cost).toBe(MIN_INFLATED_ENTRY_COST);
  });

  it('charges the whole cap for an entry whose deflate data does not decode', () => {
    const zip = zipWithUndecodableEntries(
      Buffer.from(zipSync({ 'a.md': strToU8('x'.repeat(4096)) })),
      ['a.md']
    );

    expect(inflateZipEntryCapped(zip, onlyRecord(zip), CAP)).toEqual({
      outcome: 'unreadable',
      cost: CAP,
    });
  });

  it('calls an entry whose local header lies past the end of the file unreadable', () => {
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('notes') }));
    const record = { ...onlyRecord(zip), localHeaderOffset: zip.length };

    expect(inflateZipEntryCapped(zip, record, CAP)).toEqual({
      outcome: 'unreadable',
      cost: 0,
    });
  });
});

describe('inflateZipEntriesCapped', () => {
  it('reads every wanted entry and charges each its cost', async () => {
    const zip = Buffer.from(
      zipSync({
        'a.md': strToU8('first'),
        'photo.png': new Uint8Array(1024),
        'b.md': strToU8('second'),
      })
    );
    const allowance = new RecordingAllowance(CAP, CAP);

    const { read, entries } = await readAll(
      zip,
      (name) => name.endsWith('.md'),
      allowance
    );

    expect(read).toEqual({ overCap: 0, unreadable: 0 });
    expect(entries.map(([name, bytes]) => [name, asText(bytes)])).toEqual([
      ['a.md', 'first'],
      ['b.md', 'second'],
    ]);
    expect(allowance.charges).toHaveLength(2);
  });

  it('refuses entries whose bytes overlap an earlier entry', async () => {
    const page = Buffer.from('shared notes');
    const zip = storedZipOfSharedRecord(
      page,
      ['a.md', 'b.md', 'c.md'].map((name) => ({
        name,
        size: page.length,
        originalSize: page.length,
      }))
    );
    const allowance = new RecordingAllowance(CAP, CAP);

    const { read, entries } = await readAll(zip, isAnyName, allowance);

    expect(entries.map(([name]) => name)).toEqual(['a.md']);
    expect(read).toEqual({ overCap: 0, unreadable: 2 });
    expect(allowance.charges).toEqual([MIN_INFLATED_ENTRY_COST]);
  });

  it('stops reading the archive after repeated undecodable entries, each charged the cap', async () => {
    const inflateRaw = vi.spyOn(zlib, 'inflateRawSync');
    const files: Record<string, Uint8Array> = {};
    const broken: string[] = [];
    for (let index = 0; index < 2 * MAX_UNDECODABLE_ENTRIES; index++) {
      files[`broken-${index}.md`] = strToU8('y'.repeat(4096));
      broken.push(`broken-${index}.md`);
    }
    files['good.md'] = strToU8('good notes');
    const zip = zipWithUndecodableEntries(Buffer.from(zipSync(files)), broken);
    const allowance = new RecordingAllowance(100 * CAP, CAP);

    const { read, entries } = await readAll(zip, isAnyName, allowance);

    expect(entries).toEqual([]);
    expect(read).toEqual({
      overCap: 0,
      unreadable: MAX_UNDECODABLE_ENTRIES,
    });
    expect(inflateRaw).toHaveBeenCalledTimes(MAX_UNDECODABLE_ENTRIES);
    expect(allowance.charges).toEqual(
      Array.from({ length: MAX_UNDECODABLE_ENTRIES }, () => CAP)
    );
  });

  it('inflates nothing once the allowance is spent', async () => {
    const inflateRaw = vi.spyOn(zlib, 'inflateRawSync');
    const zip = Buffer.from(zipSync({ 'a.md': strToU8('notes') }));

    const { read, entries } = await readAll(
      zip,
      isAnyName,
      new RecordingAllowance(0, CAP)
    );

    expect(entries).toEqual([]);
    expect(read).toEqual({ overCap: 1, unreadable: 0 });
    expect(inflateRaw).not.toHaveBeenCalled();
  });

  it('charges many one-byte entries the minimum cost each until the allowance runs out, keeping only their own bytes', async () => {
    const files: Record<string, Uint8Array> = {};
    for (let index = 0; index < 100; index++) {
      files[`tiny-${index}.md`] = strToU8('x');
    }
    const zip = Buffer.from(zipSync(files));
    const allowance = new RecordingAllowance(10 * MIN_INFLATED_ENTRY_COST, CAP);

    const { read, entries } = await readAll(zip, isAnyName, allowance);

    expect(entries).toHaveLength(10);
    expect(entries.map(([, bytes]) => bytes.buffer.byteLength)).toEqual(
      Array.from({ length: 10 }, () => 1)
    );
    expect(read).toEqual({ overCap: 90, unreadable: 0 });
    expect(allowance.spent).toBe(true);
  });

  it('charges many empty stored entries the minimum cost each until the allowance runs out', async () => {
    const files: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (let index = 0; index < 100; index++) {
      files[`empty-${index}.html`] = [new Uint8Array(0), { level: 0 }];
    }
    const zip = Buffer.from(zipSync(files));
    const allowance = new RecordingAllowance(10 * MIN_INFLATED_ENTRY_COST, CAP);

    const { read, entries } = await readAll(zip, isAnyName, allowance);

    expect(entries).toHaveLength(10);
    expect(read).toEqual({ overCap: 90, unreadable: 0 });
    expect(allowance.spent).toBe(true);
  });

  it('stops inflating once the visitor has enough', async () => {
    const inflateRaw = vi.spyOn(zlib, 'inflateRawSync');
    const zip = Buffer.from(
      zipSync({
        'a.md': strToU8('first'),
        'b.md': strToU8('second'),
        'c.md': strToU8('third'),
      })
    );

    const { entries } = await readAll(
      zip,
      isAnyName,
      new RecordingAllowance(CAP, CAP),
      1
    );

    expect(entries.map(([name]) => name)).toEqual(['a.md']);
    expect(inflateRaw).toHaveBeenCalledTimes(1);
  });
});
