import { Inflate } from 'fflate';

import { readZipDirectory, type ZipDirectoryRecord } from './walkZipDirectory';

const STORED = 0;
const DEFLATED = 8;
const LOCAL_HEADER_BYTES = 30;

// DEFLATE expands at most about 1032:1, so one pushed chunk of this size
// produces at most about 1 MB: the cap is overshot by at most that much, and
// each synchronous step stays short.
export const INFLATE_INPUT_CHUNK_BYTES = 1024;

export type CappedZipEntryRead =
  | { outcome: 'read'; bytes: Uint8Array; producedBytes: number }
  | { outcome: 'over_cap'; producedBytes: number }
  | { outcome: 'unreadable'; producedBytes: number };

function entryData(
  contents: Uint8Array,
  record: ZipDirectoryRecord
): Uint8Array | null {
  const header = record.localHeaderOffset;
  if (header + LOCAL_HEADER_BYTES > contents.length) return null;
  const local = Buffer.from(
    contents.buffer,
    contents.byteOffset + header,
    LOCAL_HEADER_BYTES
  );
  const start =
    header +
    LOCAL_HEADER_BYTES +
    local.readUInt16LE(26) +
    local.readUInt16LE(28);
  if (start > contents.length) return null;
  return contents.subarray(start, start + record.compressedSize);
}

function joined(chunks: Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}

function inflateCapped(
  compressed: Uint8Array,
  maxBytes: number
): CappedZipEntryRead {
  const chunks: Uint8Array[] = [];
  let producedBytes = 0;
  const inflater = new Inflate((chunk) => {
    producedBytes += chunk.length;
    if (producedBytes <= maxBytes) chunks.push(chunk);
  });
  try {
    let at = 0;
    do {
      const end = Math.min(at + INFLATE_INPUT_CHUNK_BYTES, compressed.length);
      inflater.push(compressed.subarray(at, end), end === compressed.length);
      if (producedBytes > maxBytes)
        return { outcome: 'over_cap', producedBytes };
      at = end;
    } while (at < compressed.length);
  } catch {
    return { outcome: 'unreadable', producedBytes };
  }
  return {
    outcome: 'read',
    bytes: joined(chunks, producedBytes),
    producedBytes,
  };
}

// Inflates one entry from the compressed bytes its directory record points
// at, stopping as soon as the output passes `maxBytes`, whatever the entry
// declares. A stored entry is copied by its compressed size, as fflate does.
export function inflateZipEntryCapped(
  contents: Uint8Array,
  record: ZipDirectoryRecord,
  maxBytes: number
): CappedZipEntryRead {
  const compressed = entryData(contents, record);
  if (compressed == null) return { outcome: 'unreadable', producedBytes: 0 };
  if (record.compression === STORED) {
    const producedBytes = compressed.length;
    if (producedBytes > maxBytes) return { outcome: 'over_cap', producedBytes };
    return { outcome: 'read', bytes: compressed, producedBytes };
  }
  if (record.compression === DEFLATED) {
    return inflateCapped(compressed, maxBytes);
  }
  return { outcome: 'unreadable', producedBytes: 0 };
}

export interface InflateAllowance {
  readonly spent: boolean;
  readonly entryLimit: number;
  charge(producedBytes: number): void;
}

export interface CappedZipEntries {
  entries: Record<string, Uint8Array>;
  overCap: number;
  unreadable: number;
}

// Every wanted entry, inflated one at a time under `allowance`: an entry is
// charged what it actually produced, kept or not, and once the allowance is
// spent no further entry is inflated.
export function inflateZipEntriesCapped(
  contents: Uint8Array,
  wanted: (name: string) => boolean,
  allowance: InflateAllowance
): CappedZipEntries | 'unreadable' {
  const records = readZipDirectory(contents);
  if (records === 'unreadable') return 'unreadable';
  const read: CappedZipEntries = { entries: {}, overCap: 0, unreadable: 0 };
  for (const record of records) {
    if (!wanted(record.name)) continue;
    if (allowance.spent) {
      read.overCap += 1;
      continue;
    }
    const entry = inflateZipEntryCapped(contents, record, allowance.entryLimit);
    allowance.charge(entry.producedBytes);
    if (entry.outcome === 'read') {
      read.entries[record.name] = entry.bytes;
    } else if (entry.outcome === 'over_cap') {
      read.overCap += 1;
    } else {
      read.unreadable += 1;
    }
  }
  return read;
}
