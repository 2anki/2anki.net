import zlib from 'zlib';

import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';

// SheetJS opens a workbook zip by inflating every entry its directory lists
// and holding them all at once, so a crafted file of a few hundred KB holds
// gigabytes outside the conversion child's V8 heap cap. This walk reads the
// archive the way SheetJS's parse_zip and parse_local_file do and charges
// each entry the larger of what it inflates to and the buffer SheetJS
// allocates for it, so nothing past the budget is inflated, here or by
// SheetJS. Anything the walk cannot read the way SheetJS would is refused, so
// SheetJS only sees an archive whose every entry was measured, and entries
// whose bytes overlap are refused, so no compressed byte is inflated twice.
//
// SheetJS parses every byte of sheet and string XML into strings and cell
// objects in the 1 GB child heap, so no workbook with anywhere near 512 MB of
// XML converts; the rest of the budget is room for pictures, which inflate
// about 1:1. A spreadsheet has a few parts per sheet, so 10,000 entries is a
// workbook of thousands of sheets.
export interface WorkbookArchiveLimits {
  maxEntries: number;
  maxInflatedBytes: number;
}

export const WORKBOOK_ARCHIVE_LIMITS: WorkbookArchiveLimits = {
  maxEntries: 10_000,
  maxInflatedBytes: 512 * 1024 * 1024,
};

const END_RECORD_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const DIRECTORY_ENTRY_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const STORED = 0;
const DEFLATED = 8;
const FLAGS_SHEETJS_REFUSES = 0x2041;
const ZIP64_SIZES_FIELD = 0x0001;
const NUL = String.fromCharCode(0);
const ZIP64_SIZES_BYTES = 16;
const SHEETJS_FIRST_GROWING_BUFFER = 1 << 18;
const SHEETJS_INFLATE_WINDOW = 32767;

// Named and coded like zip.tsx's IncompleteZipError, which is what
// zipErrorCode, jobFailureReason and isExpectedUploadState match on, so the
// user gets the damaged-file sentence and code. Importing that class would
// pull the whole zip handler into every CSV and spreadsheet read.
export class DamagedWorkbookArchiveError extends Error {
  code = 'ZIP_INVALID';

  constructor() {
    super(DAMAGED_ZIP_MESSAGE);
    this.name = 'IncompleteZipError';
  }
}

type RefusalReason =
  | 'too_many_entries'
  | 'over_budget'
  | 'undecodable'
  | 'unreadable'
  | 'nested_archive'
  | 'overlapping';

type EntryRefusal = 'undecodable' | 'unreadable' | 'nested_archive';

interface MeasuredEntry {
  cost: number;
  end: number;
}

interface DirectoryEntry {
  localHeader: number;
  extra: Buffer;
}

function readUInt16(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 2 <= bytes.length ? bytes.readUInt16LE(at) : null;
}

function readUInt32(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 4 <= bytes.length ? bytes.readUInt32LE(at) : null;
}

interface Zip64Sizes {
  inflated: number;
  compressed: number;
}

function readUInt64(bytes: Buffer, at: number): number {
  return bytes.readUInt32LE(at + 4) * 2 ** 32 + bytes.readUInt32LE(at);
}

// parse_extra_field: SheetJS reads sixteen bytes of sizes after a ZIP64
// field's header whatever the field's own length says, the inflated size then
// the compressed one, and the last such field wins. A byte it reads past the
// extra block counts as 0, so a field cut short gives sizes this walk would
// have to guess at: null, and the archive is refused.
function zip64Sizes(extra: Buffer): Zip64Sizes | null {
  const sizes = { inflated: 0, compressed: 0 };
  let at = 0;
  while (at <= extra.length - 4) {
    const fieldLength = extra.readUInt16LE(at + 2);
    if (extra.readUInt16LE(at) === ZIP64_SIZES_FIELD) {
      if (at + 4 + ZIP64_SIZES_BYTES > extra.length) return null;
      sizes.inflated = readUInt64(extra, at + 4);
      sizes.compressed = readUInt64(extra, at + 12);
    }
    at += 4 + fieldLength;
  }
  return sizes;
}

// SheetJS refuses Apple Numbers documents only after opening what they hold:
// an 'Index.zip' entry (CFB.find matches any path segment, in any case, with
// NULs dropped) is read as a second workbook, and '.iwa' parts are Snappy-
// decompressed, and this walk measures neither. No xlsx holds one.
function opensAnotherArchive(name: string): boolean {
  const normalized = name.toUpperCase().split(NUL).join('');
  return (
    normalized.split('/').includes('INDEX.ZIP') || normalized.endsWith('.IWA')
  );
}

function isOverOutputLimit(err: unknown): boolean {
  return (
    err instanceof RangeError &&
    (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
  );
}

interface Inflation {
  length: number;
  bytesRead: number;
}

function inflate(data: Buffer, outputLimit: number): Inflation | null {
  try {
    const { buffer, engine } = zlib.inflateRawSync(data, {
      maxOutputLength: outputLimit,
      info: true,
    }) as unknown as { buffer: Buffer; engine: zlib.Zlib };
    return { length: buffer.length, bytesRead: engine.bytesWritten };
  } catch (err) {
    if (isOverOutputLimit(err)) {
      return { length: outputLimit, bytesRead: data.length };
    }
    return null;
  }
}

// inflate() in SheetJS: an entry declaring a size gets a buffer of exactly
// that size; one declaring 0, as entries whose sizes follow in a data
// descriptor do, starts at 256 KB and doubles whenever less than a 32 KB
// window is free, so it can end at twice the written bytes plus two windows,
// unless its stream is the two-byte empty stream SheetJS skips.
function sheetjsBufferFor(
  declaredSize: number,
  data: Buffer,
  inflated: number
): number {
  if (declaredSize > 0) return Math.max(declaredSize, inflated);
  if (data[0] === 3 && (data[1] & 3) === 0) return 0;
  return Math.max(
    SHEETJS_FIRST_GROWING_BUFFER,
    2 * (inflated + SHEETJS_INFLATE_WINDOW)
  );
}

// What SheetJS holds for the entry whose local header starts at
// `localHeader`. A deflate stream zlib cannot decode is refused: SheetJS's
// own inflater spins forever or keeps writing on one, so its size has no
// bound.
function entryCost(
  bytes: Buffer,
  localHeader: number,
  directoryExtra: Buffer,
  budgetLeft: number
): MeasuredEntry | EntryRefusal {
  const flags = readUInt16(bytes, localHeader + 6);
  const method = readUInt16(bytes, localHeader + 8);
  const headerCompressedSize = readUInt32(bytes, localHeader + 18);
  const headerSize = readUInt32(bytes, localHeader + 22);
  const nameLength = readUInt16(bytes, localHeader + 26);
  const extraLength = readUInt16(bytes, localHeader + 28);
  if (
    flags == null ||
    method == null ||
    headerCompressedSize == null ||
    headerSize == null ||
    nameLength == null ||
    extraLength == null ||
    (flags & FLAGS_SHEETJS_REFUSES) !== 0
  ) {
    return 'unreadable';
  }
  const nameStart = localHeader + LOCAL_HEADER_BYTES;
  const extraStart = nameStart + nameLength;
  const dataStart = extraStart + extraLength;
  if (dataStart > bytes.length) return 'unreadable';
  if (opensAnotherArchive(bytes.toString('latin1', nameStart, extraStart))) {
    return 'nested_archive';
  }
  const localZip64 = zip64Sizes(bytes.subarray(extraStart, dataStart));
  const directoryZip64 = zip64Sizes(directoryExtra);
  if (localZip64 == null || directoryZip64 == null) return 'unreadable';
  let declaredSize = headerSize;
  let compressedSize = headerCompressedSize;
  if (extraLength > 0) {
    declaredSize = localZip64.inflated || declaredSize;
    compressedSize = localZip64.compressed || compressedSize;
    declaredSize = directoryZip64.inflated || declaredSize;
    compressedSize = directoryZip64.compressed || compressedSize;
  }
  if (method === STORED) {
    const end = dataStart + compressedSize;
    return end > bytes.length ? 'unreadable' : { cost: compressedSize, end };
  }
  if (method !== DEFLATED) return 'unreadable';
  if (declaredSize > budgetLeft) {
    return { cost: declaredSize, end: bytes.length };
  }
  const data = bytes.subarray(dataStart);
  const inflation = inflate(data, budgetLeft + 1);
  if (inflation == null) return 'undecodable';
  return {
    cost: sheetjsBufferFor(declaredSize, data, inflation.length),
    end: dataStart + inflation.bytesRead,
  };
}

function refuse(
  reason: RefusalReason,
  entries: number | null,
  limits: WorkbookArchiveLimits
): never {
  console.info('[xlsx] workbook archive refused before reading', {
    reason,
    entries,
    maxEntries: limits.maxEntries,
    maxInflatedBytes: limits.maxInflatedBytes,
  });
  if (reason === 'too_many_entries') {
    throw new ZipTooManyEntriesError(limits.maxEntries);
  }
  if (reason === 'over_budget') {
    throw new ZipDecompressedTooLargeError(limits.maxInflatedBytes);
  }
  throw new DamagedWorkbookArchiveError();
}

function readDirectory(
  bytes: Buffer,
  directoryStart: number,
  entries: number
): DirectoryEntry[] | null {
  const directory: DirectoryEntry[] = [];
  let cursor = directoryStart;
  for (let index = 0; index < entries; index++) {
    const nameLength = readUInt16(bytes, cursor + 28);
    const extraLength = readUInt16(bytes, cursor + 30);
    const commentLength = readUInt16(bytes, cursor + 32);
    const localHeader = readUInt32(bytes, cursor + 42);
    if (
      nameLength == null ||
      extraLength == null ||
      commentLength == null ||
      localHeader == null
    ) {
      return null;
    }
    const extraStart = cursor + DIRECTORY_ENTRY_BYTES + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > bytes.length) return null;
    directory.push({
      localHeader,
      extra: bytes.subarray(extraStart, extraStart + extraLength),
    });
    cursor = next;
  }
  return directory;
}

export function refuseOversizedWorkbookArchive(
  bytes: Buffer,
  limits: WorkbookArchiveLimits = WORKBOOK_ARCHIVE_LIMITS
): void {
  const endRecord = bytes.lastIndexOf(
    END_RECORD_SIGNATURE,
    bytes.length - END_RECORD_SIGNATURE.length
  );
  const entries = endRecord === -1 ? null : readUInt16(bytes, endRecord + 8);
  const directoryStart =
    endRecord === -1 ? null : readUInt32(bytes, endRecord + 16);
  if (entries == null || directoryStart == null) {
    return refuse('unreadable', null, limits);
  }
  if (entries > limits.maxEntries) {
    refuse('too_many_entries', entries, limits);
  }
  const directory = readDirectory(bytes, directoryStart, entries);
  if (directory == null) return refuse('unreadable', entries, limits);
  directory.sort((a, b) => a.localHeader - b.localHeader);
  let previousEnd = 0;
  let inflatedBytes = 0;
  for (const entry of directory) {
    if (entry.localHeader < previousEnd) {
      refuse('overlapping', entries, limits);
    }
    const measured = entryCost(
      bytes,
      entry.localHeader,
      entry.extra,
      limits.maxInflatedBytes - inflatedBytes
    );
    if (typeof measured === 'string') refuse(measured, entries, limits);
    inflatedBytes += measured.cost;
    if (inflatedBytes > limits.maxInflatedBytes) {
      refuse('over_budget', entries, limits);
    }
    previousEnd = measured.end;
  }
}
