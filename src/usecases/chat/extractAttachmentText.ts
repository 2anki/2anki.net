import { unzipSync } from 'fflate';
import * as cheerio from 'cheerio';

import type { ChatAttachment } from './buildAttachmentBlocks';
import { declaredWordBodyBytes } from '../../infrastracture/adapters/fileConversion/wordDocumentTooLong';
import {
  isHiddenFileOrDirectory,
  isHTMLFile,
  isMarkdownFile,
} from '../../lib/storage/checks';
import { MAX_ARCHIVE_ENTRIES } from '../../lib/zip/zipLimits';
import { walkZipDirectory } from '../../lib/zip/walkZipDirectory';
import { runDocxToHtml } from '../../lib/conversionPool';
import {
  isConversionChildCrashedError,
  isConversionTimedOutError,
  isWorkerTerminationError,
} from '../../lib/workerTermination';

export const ZIP_MIME = 'application/zip';
export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MARKDOWN_MIME = 'text/markdown';
export const PLAIN_TEXT_MIME = 'text/plain';

export const TEXT_EXTRACTABLE_MIMES = new Set<string>([
  ZIP_MIME,
  DOCX_MIME,
  MARKDOWN_MIME,
  PLAIN_TEXT_MIME,
]);

export const MAX_TEXT_PER_FILE = 50_000;
export const MAX_TEXT_TOTAL = 200_000;

// Zip entries are inflated in the server process, and fflate allocates each
// entry's declared size before inflating it, so a small zip that declares
// gigabytes would ask the server for gigabytes. One budget covers every
// archive in a request: a zip is charged for the HTML and Markdown entries it
// reads, a docx for every entry it declares. A Word document is converted in
// a conversion child, so its charge only refuses an oversized one early.
export const MAX_REQUEST_INFLATED_BYTES = 16 * 1024 * 1024;
export const MAX_ZIP_ENTRY_PARSE_CHARS = 512 * 1024;
export const MAX_REQUEST_PARSE_CHARS = 4 * MAX_ZIP_ENTRY_PARSE_CHARS;
// mammoth holds about 40 bytes of heap per byte of word/document.xml (see
// wordDocumentTooLong.ts); a body declared over 4 MB is refused before the
// conversion child is asked, so a chat request is not held for its run limit.
// That is still hundreds of pages of ordinary Word text.
export const MAX_CHAT_WORD_BODY_BYTES = 4 * 1024 * 1024;
const TRUNCATION_MARKER = '\n[…truncated]';

export interface ExtractedAttachmentText {
  fileName: string;
  text: string;
}

export function isTextExtractableMime(mimeType: string): boolean {
  return TEXT_EXTRACTABLE_MIMES.has(mimeType);
}

function isUnsafeZipEntryName(name: string): boolean {
  if (name.startsWith('/') || name.startsWith('\\')) return true;
  if (/^[A-Za-z]:[\\/]/.test(name)) return true;
  const segments = name.split(/[\\/]/);
  return segments.includes('..');
}

class ParseBudget {
  private remaining = MAX_REQUEST_PARSE_CHARS;

  get spent(): boolean {
    return this.remaining <= 0;
  }

  takePrefix(text: string, maxChars: number): string {
    const prefix = text.slice(0, Math.min(maxChars, this.remaining));
    this.remaining -= prefix.length;
    return prefix;
  }
}

class InflateBudget {
  private remaining = MAX_REQUEST_INFLATED_BYTES;

  tryCharge(bytes: number): boolean {
    if (bytes > this.remaining) return false;
    this.remaining -= bytes;
    return true;
  }
}

interface RequestBudgets {
  parse: ParseBudget;
  inflate: InflateBudget;
}

function allocatedBytes(sizes: { size: number; originalSize: number }) {
  return Math.max(sizes.size, sizes.originalSize);
}

function declaredArchiveInflatedBytes(data: Buffer): number | null {
  let entries = 0;
  let inflatedBytes = 0;
  const walk = walkZipDirectory(data, (entry) => {
    entries += 1;
    if (entries > MAX_ARCHIVE_ENTRIES) return 'stop';
    inflatedBytes += allocatedBytes({
      size: entry.compressedSize,
      originalSize: entry.originalSize,
    });
    return 'continue';
  });
  if (walk === 'complete') return inflatedBytes;
  console.warn('[chat] skipped an archive attachment', {
    reason: 'unreadable or over the entry ceiling',
    maxEntries: MAX_ARCHIVE_ENTRIES,
  });
  return null;
}

function trimTrailingSpacesAndTabs(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) {
    end -= 1;
  }
  return line.slice(0, end);
}

function trimLineEnds(text: string): string {
  return text.split('\n').map(trimTrailingSpacesAndTabs).join('\n');
}

function htmlToText(html: string): string {
  const $ = cheerio.load(html);
  $('script, style').remove();
  return trimLineEnds($.root().text())
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MAX_UTF8_BYTES_PER_UTF16_UNIT = 3;

function decodeLeadingBytes(bytes: Uint8Array, chars: number): string {
  const leading = bytes.subarray(0, chars * MAX_UTF8_BYTES_PER_UTF16_UNIT);
  return new TextDecoder().decode(leading, {
    stream: leading.length < bytes.length,
  });
}

function readZipEntryText(
  name: string,
  bytes: Uint8Array,
  budget: ParseBudget
): string | null {
  if (budget.spent) return null;
  const decodePrefix = () =>
    budget.takePrefix(
      decodeLeadingBytes(bytes, MAX_ZIP_ENTRY_PARSE_CHARS),
      MAX_ZIP_ENTRY_PARSE_CHARS
    );
  if (isHTMLFile(name)) return htmlToText(decodePrefix());
  if (isMarkdownFile(name)) return decodePrefix();
  return null;
}

function isReadableZipTextEntry(name: string): boolean {
  return (
    !isHiddenFileOrDirectory(name) &&
    !isUnsafeZipEntryName(name) &&
    Boolean(isHTMLFile(name) || isMarkdownFile(name))
  );
}

function readZipTextEntries(
  data: Buffer,
  inflate: InflateBudget
): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(data), {
    filter: (file) =>
      isReadableZipTextEntry(file.name) &&
      inflate.tryCharge(allocatedBytes(file)),
  });
}

function extractZipText(data: Buffer, budgets: RequestBudgets): string {
  if (budgets.parse.spent) return '';
  if (declaredArchiveInflatedBytes(data) == null) return '';
  const loadedZip = readZipTextEntries(data, budgets.inflate);

  const parts: string[] = [];
  let collected = 0;
  for (const name of Object.keys(loadedZip)) {
    if (collected >= MAX_TEXT_PER_FILE) break;
    if (isUnsafeZipEntryName(name) || name.includes('__MACOSX/')) continue;
    const text = readZipEntryText(name, loadedZip[name], budgets.parse);
    if (text == null) continue;
    parts.push(text);
    collected += text.length;
  }
  return parts.join('\n\n').trim();
}

function wordBodyFitsTheChatLimit(data: Buffer): boolean {
  const bodyBytes = declaredWordBodyBytes(data);
  if (bodyBytes != null && bodyBytes <= MAX_CHAT_WORD_BODY_BYTES) return true;
  console.warn('[chat] skipped a docx attachment with an unbounded Word body', {
    declaredBodyBytes: bodyBytes,
    maxBytes: MAX_CHAT_WORD_BODY_BYTES,
  });
  return false;
}

function conversionFailureReason(err: unknown): string {
  if (isConversionChildCrashedError(err)) return 'crashed';
  if (isConversionTimedOutError(err)) return 'timed_out';
  if (isWorkerTerminationError(err)) return 'shutdown';
  return 'failed';
}

async function convertedInTheConversionChild(
  data: Buffer
): Promise<string | null> {
  try {
    return await runDocxToHtml(data);
  } catch (err) {
    console.warn(
      '[chat] skipped a docx attachment the conversion child did not convert',
      { reason: conversionFailureReason(err) }
    );
    return null;
  }
}

async function extractDocxText(
  data: Buffer,
  budgets: RequestBudgets
): Promise<string> {
  if (budgets.parse.spent) return '';
  const inflatedBytes = declaredArchiveInflatedBytes(data);
  if (inflatedBytes == null) return '';
  if (!wordBodyFitsTheChatLimit(data)) return '';
  if (!budgets.inflate.tryCharge(inflatedBytes)) {
    console.warn('[chat] skipped a docx attachment over the inflated budget', {
      declaredInflatedBytes: inflatedBytes,
      maxBytes: MAX_REQUEST_INFLATED_BYTES,
    });
    return '';
  }
  const html = await convertedInTheConversionChild(data);
  if (html == null) return '';
  return htmlToText(budgets.parse.takePrefix(html, MAX_REQUEST_PARSE_CHARS));
}

async function extractOne(
  attachment: ChatAttachment,
  budgets: RequestBudgets
): Promise<string> {
  switch (attachment.mimeType) {
    case ZIP_MIME:
      return extractZipText(attachment.data, budgets);
    case DOCX_MIME:
      return extractDocxText(attachment.data, budgets);
    case MARKDOWN_MIME:
    case PLAIN_TEXT_MIME:
      return attachment.data.toString('utf8');
    default:
      return '';
  }
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + TRUNCATION_MARKER;
}

export async function extractAttachmentText(
  attachments: ChatAttachment[]
): Promise<ExtractedAttachmentText[]> {
  const out: ExtractedAttachmentText[] = [];
  let totalBudget = MAX_TEXT_TOTAL;
  const budgets: RequestBudgets = {
    parse: new ParseBudget(),
    inflate: new InflateBudget(),
  };

  for (const attachment of attachments) {
    if (!isTextExtractableMime(attachment.mimeType)) continue;
    if (totalBudget <= 0) break;

    const raw = (await extractOne(attachment, budgets)).trim();
    if (raw.length === 0) continue;

    const perFileCap = Math.min(MAX_TEXT_PER_FILE, totalBudget);
    const text = capText(raw, perFileCap);
    totalBudget -= text.length;

    out.push({
      fileName: attachment.fileName ?? 'attachment',
      text,
    });
  }

  return out;
}

export function buildAttachmentTextBlock(
  extracted: ExtractedAttachmentText[]
): string {
  if (extracted.length === 0) return '';
  return extracted
    .map((file) => `<file name="${file.fileName}">\n${file.text}\n</file>`)
    .join('\n\n');
}
