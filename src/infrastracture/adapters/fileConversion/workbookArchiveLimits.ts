import zlib from 'zlib';

import { DAMAGED_ZIP_MESSAGE } from '../../../lib/zip/damagedZipMessage';
import {
  ZipDecompressedTooLargeError,
  ZipTooManyEntriesError,
} from '../../../lib/zip/zipTooLargeErrors';

// SheetJS opens a workbook zip by inflating every entry its directory lists
// and holding them all at once, whatever each entry declares, so a crafted
// file of a few hundred KB holds gigabytes outside the conversion child's
// V8 heap cap. This walk reads the archive the way SheetJS's parse_zip does
// (the last end record, the entry count and directory offset in it, each
// directory entry's local header and the deflate stream after it) and
// inflates each entry under the budget still left, so nothing past the
// budget is inflated, here or by SheetJS.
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

type RefusalReason = 'too_many_entries' | 'over_budget' | 'undecodable';

function readUInt16(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 2 <= bytes.length ? bytes.readUInt16LE(at) : null;
}

function readUInt32(bytes: Buffer, at: number): number | null {
  return at >= 0 && at + 4 <= bytes.length ? bytes.readUInt32LE(at) : null;
}

function isOverOutputLimit(err: unknown): boolean {
  return (
    err instanceof RangeError &&
    (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
  );
}

// What SheetJS inflates for the entry whose local header starts at
// `localHeader`: null when SheetJS stops reading the archive there, the
// inflated length otherwise, or 'undecodable' when the deflate stream does
// not decode. SheetJS's own inflater spins forever or keeps writing on such
// a stream, so its size cannot be bounded and it is refused.
function inflatedEntryBytes(
  bytes: Buffer,
  localHeader: number,
  budgetLeft: number
): number | 'undecodable' | null {
  const flags = readUInt16(bytes, localHeader + 6);
  const method = readUInt16(bytes, localHeader + 8);
  const nameLength = readUInt16(bytes, localHeader + 26);
  const extraLength = readUInt16(bytes, localHeader + 28);
  if (
    flags == null ||
    method == null ||
    nameLength == null ||
    extraLength == null ||
    (flags & FLAGS_SHEETJS_REFUSES) !== 0
  ) {
    return null;
  }
  if (method === STORED) return 0;
  if (method !== DEFLATED) return null;
  const dataStart = localHeader + LOCAL_HEADER_BYTES + nameLength + extraLength;
  const outputLimit = budgetLeft + 1;
  try {
    return zlib.inflateRawSync(bytes.subarray(dataStart), {
      maxOutputLength: outputLimit,
    }).length;
  } catch (err) {
    if (isOverOutputLimit(err)) return outputLimit;
    return 'undecodable';
  }
}

function refuse(
  reason: RefusalReason,
  entries: number,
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
  if (reason === 'undecodable') {
    throw new DamagedWorkbookArchiveError();
  }
  throw new ZipDecompressedTooLargeError(limits.maxInflatedBytes);
}

export function refuseOversizedWorkbookArchive(
  bytes: Buffer,
  limits: WorkbookArchiveLimits = WORKBOOK_ARCHIVE_LIMITS
): void {
  const endRecord = bytes.lastIndexOf(
    END_RECORD_SIGNATURE,
    bytes.length - END_RECORD_SIGNATURE.length
  );
  const entries = readUInt16(bytes, endRecord + 8);
  let cursor = readUInt32(bytes, endRecord + 16);
  if (entries == null || cursor == null) return;
  if (entries > limits.maxEntries) {
    refuse('too_many_entries', entries, limits);
  }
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
      return;
    }
    const entryBytes = inflatedEntryBytes(
      bytes,
      localHeader,
      limits.maxInflatedBytes - inflatedBytes
    );
    if (entryBytes == null) return;
    if (entryBytes === 'undecodable') refuse('undecodable', entries, limits);
    inflatedBytes += entryBytes;
    if (inflatedBytes > limits.maxInflatedBytes) {
      refuse('over_budget', entries, limits);
    }
    cursor += DIRECTORY_ENTRY_BYTES + nameLength + extraLength + commentLength;
  }
}
