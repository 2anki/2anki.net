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
// each entry the larger of what it inflates to and the size SheetJS sizes its
// output buffer by, so nothing past the budget is inflated, here or by
// SheetJS. Anything the walk cannot read the way SheetJS would is refused, so
// SheetJS only sees an archive whose every entry was measured.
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
  | 'nested_archive';

type EntryRefusal = 'undecodable' | 'unreadable' | 'nested_archive';

function readUInt16(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 2 <= bytes.length ? bytes.readUInt16LE(at) : null;
}

function readUInt32(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 4 <= bytes.length ? bytes.readUInt32LE(at) : null;
}

// parse_extra_field: SheetJS reads a ZIP64 field's first eight bytes as the
// inflated size whatever the field's own length says, the last such field
// wins, and a size read past the extra block is NaN, which SheetJS ignores.
function zip64InflatedSize(extra: Buffer): number {
  let size = 0;
  let at = 0;
  while (at <= extra.length - 4) {
    const fieldLength = extra.readUInt16LE(at + 2);
    if (extra.readUInt16LE(at) === ZIP64_SIZES_FIELD) {
      const low = readUInt32(extra, at + 4);
      const high = readUInt32(extra, at + 8);
      size = low == null || high == null ? 0 : high * 2 ** 32 + low;
    }
    at += 4 + fieldLength;
  }
  return size;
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

function inflatedLength(data: Buffer, outputLimit: number): number | null {
  try {
    return zlib.inflateRawSync(data, { maxOutputLength: outputLimit }).length;
  } catch (err) {
    if (isOverOutputLimit(err)) return outputLimit;
    return null;
  }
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
): number | EntryRefusal {
  const flags = readUInt16(bytes, localHeader + 6);
  const method = readUInt16(bytes, localHeader + 8);
  const storedLength = readUInt32(bytes, localHeader + 18);
  const headerSize = readUInt32(bytes, localHeader + 22);
  const nameLength = readUInt16(bytes, localHeader + 26);
  const extraLength = readUInt16(bytes, localHeader + 28);
  if (
    flags == null ||
    method == null ||
    storedLength == null ||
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
  if (method === STORED) {
    return dataStart + storedLength > bytes.length ? 'unreadable' : 0;
  }
  if (method !== DEFLATED) return 'unreadable';
  let declaredSize = headerSize;
  if (extraLength > 0) {
    const localExtra = bytes.subarray(extraStart, dataStart);
    declaredSize = zip64InflatedSize(localExtra) || declaredSize;
    declaredSize = zip64InflatedSize(directoryExtra) || declaredSize;
  }
  if (declaredSize > budgetLeft) return declaredSize;
  const inflated = inflatedLength(bytes.subarray(dataStart), budgetLeft + 1);
  if (inflated == null) return 'undecodable';
  return Math.max(declaredSize, inflated);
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
  let cursor: number = directoryStart;
  let inflatedBytes = 0;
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
      return refuse('unreadable', entries, limits);
    }
    const extraStart = cursor + DIRECTORY_ENTRY_BYTES + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > bytes.length) refuse('unreadable', entries, limits);
    const cost = entryCost(
      bytes,
      localHeader,
      bytes.subarray(extraStart, extraStart + extraLength),
      limits.maxInflatedBytes - inflatedBytes
    );
    if (typeof cost === 'string') refuse(cost, entries, limits);
    inflatedBytes += cost;
    if (inflatedBytes > limits.maxInflatedBytes) {
      refuse('over_budget', entries, limits);
    }
    cursor = next;
  }
}
