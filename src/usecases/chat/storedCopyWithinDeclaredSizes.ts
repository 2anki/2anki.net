import { Inflate, zipSync } from 'fflate';

import {
  zipDirectoryRecords,
  type ZipDirectoryRecord,
} from '../../lib/zip/walkZipDirectory';

const STORED = 0;
const DEFLATED = 8;
const INFLATE_INPUT_CHUNK_BYTES = 4096;

class InflatedPastDeclaredSize extends Error {}

function inflateWithinDeclaredSize(
  compressed: Uint8Array,
  declaredBytes: number
): Uint8Array | null {
  const out = new Uint8Array(declaredBytes);
  let written = 0;
  const inflater = new Inflate((chunk) => {
    if (written + chunk.length > declaredBytes) {
      throw new InflatedPastDeclaredSize();
    }
    out.set(chunk, written);
    written += chunk.length;
  });
  try {
    for (let at = 0; at < compressed.length; at += INFLATE_INPUT_CHUNK_BYTES) {
      const end = at + INFLATE_INPUT_CHUNK_BYTES;
      inflater.push(compressed.subarray(at, end), end >= compressed.length);
    }
  } catch {
    return null;
  }
  return out.subarray(0, written);
}

function readEntry(
  data: Buffer,
  record: ZipDirectoryRecord
): Uint8Array | null {
  if (record.encrypted) return null;
  const compressed = data.subarray(
    record.dataStart,
    record.dataStart + record.compressedSize
  );
  if (record.method === STORED) return compressed;
  if (record.method === DEFLATED) {
    return inflateWithinDeclaredSize(compressed, record.originalSize);
  }
  return null;
}

export function storedCopyWithinDeclaredSizes(data: Buffer): Buffer | null {
  const records = zipDirectoryRecords(data);
  if (records === 'unreadable') return null;
  const entries: Record<string, Uint8Array> = {};
  for (const record of records) {
    const bytes = readEntry(data, record);
    if (bytes == null) return null;
    entries[record.name] = bytes;
  }
  return Buffer.from(zipSync(entries, { level: 0 }));
}
