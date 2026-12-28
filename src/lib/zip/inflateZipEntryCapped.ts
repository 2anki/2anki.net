import zlib from 'zlib';

import { readZipDirectory, type ZipDirectoryRecord } from './walkZipDirectory';

const STORED = 0;
const DEFLATED = 8;
const LOCAL_HEADER_BYTES = 30;

export const MAX_UNDECODABLE_ENTRIES = 3;
export const MIN_INFLATED_ENTRY_COST = 16 * 1024;

export type CappedZipEntryRead =
  | { outcome: 'read'; bytes: Uint8Array; cost: number }
  | { outcome: 'over_cap'; cost: number }
  | { outcome: 'unreadable'; cost: number };

interface LocatedEntry {
  record: ZipDirectoryRecord;
  start: number;
  end: number;
  compressed: Uint8Array;
}

function locate(
  contents: Uint8Array,
  record: ZipDirectoryRecord
): LocatedEntry | null {
  const start = record.localHeaderOffset;
  if (start + LOCAL_HEADER_BYTES > contents.length) return null;
  const local = Buffer.from(
    contents.buffer,
    contents.byteOffset + start,
    LOCAL_HEADER_BYTES
  );
  const dataStart =
    start +
    LOCAL_HEADER_BYTES +
    local.readUInt16LE(26) +
    local.readUInt16LE(28);
  if (dataStart > contents.length) return null;
  const compressed = contents.subarray(
    dataStart,
    dataStart + record.compressedSize
  );
  return { record, start, end: dataStart + compressed.length, compressed };
}

function isOverOutputLimit(err: unknown): boolean {
  return (
    err instanceof RangeError &&
    (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
  );
}

function readLocated(
  entry: LocatedEntry,
  maxBytes: number
): CappedZipEntryRead {
  const { compressed } = entry;
  const worstCost = Math.max(compressed.length, maxBytes);
  if (compressed.length > maxBytes) {
    return { outcome: 'over_cap', cost: compressed.length };
  }
  if (entry.record.compression === STORED) {
    return {
      outcome: 'read',
      bytes: compressed,
      cost: Math.max(MIN_INFLATED_ENTRY_COST, compressed.length),
    };
  }
  if (entry.record.compression !== DEFLATED) {
    return { outcome: 'unreadable', cost: 0 };
  }
  try {
    const inflated = zlib.inflateRawSync(compressed, {
      maxOutputLength: maxBytes,
    });
    return {
      outcome: 'read',
      bytes: Uint8Array.from(inflated),
      cost: Math.max(
        MIN_INFLATED_ENTRY_COST,
        compressed.length,
        inflated.length
      ),
    };
  } catch (err) {
    if (isOverOutputLimit(err)) return { outcome: 'over_cap', cost: worstCost };
    return { outcome: 'unreadable', cost: worstCost };
  }
}

// Inflates one entry, stopping once its output passes `maxBytes` or its
// deflate stream ends, whatever the entry declares. An inflated entry is
// copied out of zlib's chunk buffer and costs the largest of its compressed
// bytes, its produced bytes and MIN_INFLATED_ENTRY_COST; a failed inflate
// costs the whole limit. A stored entry is copied by its compressed size, as
// fflate does, and costs at least MIN_INFLATED_ENTRY_COST too, so empty
// entries cannot be visited for free.
export function inflateZipEntryCapped(
  contents: Uint8Array,
  record: ZipDirectoryRecord,
  maxBytes: number
): CappedZipEntryRead {
  const entry = locate(contents, record);
  if (entry == null) return { outcome: 'unreadable', cost: 0 };
  return readLocated(entry, maxBytes);
}

export interface InflateAllowance {
  readonly spent: boolean;
  readonly entryLimit: number;
  charge(cost: number): void;
}

export interface CappedZipEntries {
  overCap: number;
  unreadable: number;
}

export type ZipEntryVisitor = (
  name: string,
  bytes: Uint8Array
) => Promise<'continue' | 'stop'>;

function overlapping(entries: LocatedEntry[]): Set<LocatedEntry> {
  const byStart = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.start - b.entry.start || a.index - b.index);
  const overlaps = new Set<LocatedEntry>();
  let reachedEnd = 0;
  for (const { entry } of byStart) {
    if (entry.start < reachedEnd) overlaps.add(entry);
    reachedEnd = Math.max(reachedEnd, entry.end);
  }
  return overlaps;
}

// Hands every wanted entry to `visit`, inflated one at a time under
// `allowance`, until `visit` returns 'stop'. Entries whose
// bytes overlap an earlier entry's are refused, so one stretch of the file is
// never inflated twice; after MAX_UNDECODABLE_ENTRIES refusals or failures
// the rest of the archive is not read, and once the allowance is spent no
// further entry is inflated.
export async function inflateZipEntriesCapped(
  contents: Uint8Array,
  wanted: (name: string) => boolean,
  allowance: InflateAllowance,
  visit: ZipEntryVisitor
): Promise<CappedZipEntries | 'unreadable'> {
  const records = readZipDirectory(contents);
  if (records === 'unreadable') return 'unreadable';
  const read: CappedZipEntries = { overCap: 0, unreadable: 0 };
  const located: (LocatedEntry | null)[] = records
    .filter((record) => wanted(record.name))
    .map((record) => locate(contents, record));
  const overlaps = overlapping(
    located.filter((entry): entry is LocatedEntry => entry != null)
  );
  for (const entry of located) {
    if (read.unreadable >= MAX_UNDECODABLE_ENTRIES) break;
    if (entry == null || overlaps.has(entry)) {
      read.unreadable += 1;
      continue;
    }
    if (allowance.spent) {
      read.overCap += 1;
      continue;
    }
    const result = readLocated(entry, allowance.entryLimit);
    allowance.charge(result.cost);
    if (result.outcome === 'read') {
      if ((await visit(entry.record.name, result.bytes)) === 'stop') break;
    } else if (result.outcome === 'over_cap') {
      read.overCap += 1;
    } else {
      read.unreadable += 1;
    }
  }
  return read;
}
