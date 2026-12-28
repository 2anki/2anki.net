import {
  refuseHtmlTooLargeToReadInProcess,
  TagWorkBudget,
} from '../../../lib/parser/htmlTooLargeToParse';
import { logFileLabel } from '../../../lib/logging/logFileLabel';
import { walkZipDirectory } from '../../../lib/zip/walkZipDirectory';
import { runCensusDocxToHtml } from '../../../lib/conversionPool';
import { isConversionQueueRefusedError } from '../../../lib/workerTermination';
import { laneReadOwner } from '../../../lib/htmlRead/htmlReadOwner';

import { MAX_DOCX_ENTRIES } from './docxArchiveLimits';
import { opensAsZipArchive } from './tabularRows';
import { isZipContentFileSupported } from '../../../usecases/uploads/isZipContentFileSupported';
import { readHtmlOffThread } from '../../../lib/htmlRead/readHtmlOffThread';
import {
  WORD_SCAN_MAX_CHARS,
  type DocumentStructureCensus,
} from './censusFromHtml';

const TEXTUAL_EXTENSIONS = /\.(html?|md|markdown|txt|csv)$/i;

export interface ZipEntryCensus {
  name: string;
  size: number;
  supported: boolean;
}

export interface ZipStructureCensus {
  kind: 'zip';
  unreadable?: boolean;
  entryCount: number;
  nestedZipCount: number;
  supportedCount: number;
  unsupportedCount: number;
  imageCount: number;
  truncated: boolean;
  entries: ZipEntryCensus[];
}

const ZIP_CENSUS_MAX_ENTRIES = 50;
const IMAGE_ENTRY = /\.(png|jpe?g|gif|webp|bmp|svg|heic|tiff?)$/i;

// A zip made on macOS carries a __MACOSX/ twin of every entry plus ._ resource
// forks, and one made on Windows a Thumbs.db; a Finder folder adds .DS_Store.
// They are metadata, not pages or images the user put in.
export function isResourceForkEntry(name: string): boolean {
  return (
    name.startsWith('__MACOSX/') ||
    /(^|\/)(\._[^/]*|\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name)
  );
}

// Central-directory walk only, bounded by what the file can hold — no entry
// ever inflates and a zip bomb cannot hurt the diagnostics path.
export function censusZipEntries(buffer: Buffer): ZipStructureCensus {
  const all: { name: string; size: number }[] = [];
  const walk = walkZipDirectory(buffer, (entry) => {
    if (!entry.name.endsWith('/')) {
      all.push({ name: entry.name, size: entry.originalSize });
    }
    return 'continue';
  });
  if (walk === 'unreadable') {
    return {
      kind: 'zip',
      unreadable: true,
      entryCount: 0,
      nestedZipCount: 0,
      supportedCount: 0,
      unsupportedCount: 0,
      imageCount: 0,
      truncated: false,
      entries: [],
    };
  }

  const content = all.filter((e) => !isResourceForkEntry(e.name));
  const nested = content.filter((e) => /\.zip$/i.test(e.name));
  const flat = content.filter((e) => !/\.zip$/i.test(e.name));
  const entries = content.slice(0, ZIP_CENSUS_MAX_ENTRIES).map((e) => ({
    name: logFileLabel(e.name),
    size: e.size,
    supported: Boolean(isZipContentFileSupported(e.name)),
  }));

  return {
    kind: 'zip',
    entryCount: content.length,
    nestedZipCount: nested.length,
    supportedCount: flat.filter((e) => isZipContentFileSupported(e.name))
      .length,
    unsupportedCount: flat.filter((e) => !isZipContentFileSupported(e.name))
      .length,
    imageCount: flat.filter((e) => IMAGE_ENTRY.test(e.name)).length,
    truncated: content.length > ZIP_CENSUS_MAX_ENTRIES,
    entries,
  };
}

// The census runs on the server process, where mammoth costs about 18 bytes
// of heap per byte of Word text and a quarter second of event loop per
// megabyte, so mammoth runs in the memory-watched conversion child instead
// and a busy Word child or any failure there skips the census of that
// document and of the request's remaining ones. The directory's declared sizes are
// only a fast path that spares the child an honest oversized file; a crafted
// directory just sends the file to the child. One allowance is spent across
// the Word documents of a request, and the HTML that comes back is capped.
// The pages of a request are read out of one tag work budget.
export const CENSUS_MAX_DOCX_TEXT_BYTES = WORD_SCAN_MAX_CHARS;
export const CENSUS_MAX_HTML_CHARS = WORD_SCAN_MAX_CHARS;

export class CensusAllowance {
  left = CENSUS_MAX_DOCX_TEXT_BYTES;
  readonly tagWork = new TagWorkBudget();

  constructor(readonly owner: string) {}
}

async function readCensus(
  html: string,
  allowance: CensusAllowance
): Promise<DocumentStructureCensus> {
  refuseHtmlTooLargeToReadInProcess(html, allowance.tagWork);
  return readHtmlOffThread('census', html, allowance.owner);
}

const WORD_PICTURE_PREFIX = 'word/media/';

type CensusSkipReason =
  | 'over_caps'
  | 'unreadable'
  | 'lane_busy'
  | 'child_failed'
  | 'html_over_cap';

function declaredWordText(
  contents: Buffer,
  limit: number
): number | 'over_caps' | 'unreadable' {
  let entries = 0;
  let declaredBytes = 0;
  const walk = walkZipDirectory(contents, (entry) => {
    entries += 1;
    if (!entry.name.startsWith(WORD_PICTURE_PREFIX)) {
      declaredBytes += Math.max(entry.originalSize, entry.compressedSize);
    }
    return entries > MAX_DOCX_ENTRIES || declaredBytes > limit
      ? 'stop'
      : 'continue';
  });
  if (walk === 'unreadable') return 'unreadable';
  return walk === 'stopped' ? 'over_caps' : declaredBytes;
}

function skipped(reason: CensusSkipReason): null {
  console.info('[census] skipped a Word document', { reason });
  return null;
}

async function censusWordDocument(
  contents: Buffer,
  allowance: CensusAllowance
): Promise<DocumentStructureCensus | null> {
  if (allowance.left <= 0) return skipped('over_caps');
  const declared = declaredWordText(contents, allowance.left);
  if (declared === 'unreadable') return skipped('unreadable');
  if (declared === 'over_caps') return skipped('over_caps');
  allowance.left -= declared;
  let html: string;
  try {
    html = await runCensusDocxToHtml(contents, CENSUS_MAX_HTML_CHARS + 1);
  } catch (error) {
    allowance.left = 0;
    return skipped(
      isConversionQueueRefusedError(error) ? 'lane_busy' : 'child_failed'
    );
  }
  allowance.left -= Math.max(0, html.length - declared);
  if (html.length > CENSUS_MAX_HTML_CHARS) return skipped('html_over_cap');
  return readCensus(html, allowance);
}

export async function censusUploadedFile(
  file: {
    originalname: string;
    buffer: Buffer | undefined;
  },
  allowance: CensusAllowance = new CensusAllowance(laneReadOwner('census'))
): Promise<DocumentStructureCensus | ZipStructureCensus | null> {
  const { originalname, buffer } = file;
  if (buffer == null) {
    return null;
  }
  try {
    if (/\.zip$/i.test(originalname)) {
      return censusZipEntries(buffer);
    }
    if (/\.docx$/i.test(originalname)) {
      return await censusWordDocument(buffer, allowance);
    }
    if (TEXTUAL_EXTENSIONS.test(originalname) && !opensAsZipArchive(buffer)) {
      return await readCensus(buffer.toString('utf8'), allowance);
    }
    return null;
  } catch {
    return null;
  }
}
