import { inflateZipEntriesCapped } from '../../lib/zip/inflateZipEntryCapped';

import type { ChatAttachment } from './buildAttachmentBlocks';
import {
  isHiddenFileOrDirectory,
  isHTMLFile,
  isMarkdownFile,
} from '../../lib/storage/checks';
import {
  isHtmlFitToReadInProcess,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
  TagWorkBudget,
} from '../../lib/parser/htmlTooLargeToParse';
import { MAX_ARCHIVE_ENTRIES } from '../../lib/zip/zipLimits';
import { walkZipDirectory } from '../../lib/zip/walkZipDirectory';
import {
  MAX_REQUEST_PARSE_CHARS,
  MAX_ZIP_ENTRY_PARSE_CHARS,
} from './chatAttachmentLimits';
import { runDocxToHtml } from '../../lib/conversionPool';
import { readHtmlOffThread } from '../../lib/htmlRead/readHtmlOffThread';
import { userReadOwner } from '../../lib/htmlRead/htmlReadOwner';
import {
  isConversionChildCrashedError,
  isConversionQueueRefusedError,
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

// Zip entries are inflated in the server process with an output limit, so one
// stops once it passes MAX_ZIP_TEXT_ENTRY_BYTES or the request passes this cap,
// whatever size the entry declares. One budget covers every
// zip in a request: a zip is charged for the HTML and Markdown entries it
// reads.
export const MAX_REQUEST_INFLATED_BYTES = 16 * 1024 * 1024;
export {
  MAX_ZIP_ENTRY_PARSE_CHARS,
  MAX_REQUEST_PARSE_CHARS,
} from './chatAttachmentLimits';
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

  get left(): number {
    return Math.max(0, this.remaining);
  }

  takePrefix(text: string, maxChars: number): string {
    const prefix = text.slice(0, Math.min(maxChars, this.remaining));
    this.remaining -= prefix.length;
    return prefix;
  }
}

export const MAX_ZIP_TEXT_ENTRY_BYTES = MAX_REQUEST_INFLATED_BYTES / 2;

class InflateBudget {
  private remaining = MAX_REQUEST_INFLATED_BYTES;

  get spent(): boolean {
    return this.remaining <= 0;
  }

  get entryLimit(): number {
    return Math.min(MAX_ZIP_TEXT_ENTRY_BYTES, this.remaining);
  }

  charge(cost: number): void {
    this.remaining -= cost;
  }
}

interface RequestBudgets {
  parse: ParseBudget;
  inflate: InflateBudget;
  tagWork: TagWorkBudget;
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

export class ChatAttachmentNestedTooDeeplyError extends Error {
  constructor() {
    super('A chat attachment is too large or nested too deeply to read');
    this.name = 'ChatAttachmentNestedTooDeeplyError';
  }
}

async function htmlToText(
  html: string,
  tagWork: TagWorkBudget,
  owner: number
): Promise<string> {
  if (!isHtmlFitToReadInProcess(html, tagWork)) {
    throw new ChatAttachmentNestedTooDeeplyError();
  }
  try {
    return await readHtmlOffThread(
      'attachmentText',
      html,
      userReadOwner(owner)
    );
  } catch (err) {
    if (isHtmlNestedTooDeeplyError(err) || isHtmlTooLargeToParseError(err)) {
      throw new ChatAttachmentNestedTooDeeplyError();
    }
    if (isConversionQueueRefusedError(err)) {
      console.warn('[chat] the html reader was busy for an attachment', {
        reason: err.reason,
      });
      throw new ChatAttachmentBusyError();
    }
    throw err;
  }
}

const MAX_UTF8_BYTES_PER_UTF16_UNIT = 3;

function decodeLeadingBytes(bytes: Uint8Array, chars: number): string {
  const leading = bytes.subarray(0, chars * MAX_UTF8_BYTES_PER_UTF16_UNIT);
  return new TextDecoder().decode(leading, {
    stream: leading.length < bytes.length,
  });
}

async function readZipEntryText(
  name: string,
  bytes: Uint8Array,
  budget: ParseBudget,
  tagWork: TagWorkBudget,
  owner: number
): Promise<string | null> {
  if (budget.spent) return null;
  const decodePrefix = () =>
    budget.takePrefix(
      decodeLeadingBytes(bytes, MAX_ZIP_ENTRY_PARSE_CHARS),
      MAX_ZIP_ENTRY_PARSE_CHARS
    );
  if (isHTMLFile(name)) return htmlToText(decodePrefix(), tagWork, owner);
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

function warnSkippedEntries(overCap: number, unreadable: number): void {
  if (overCap > 0) {
    console.warn('[chat] skipped an archive attachment', {
      reason: 'entries over the inflated byte cap',
      skippedEntries: overCap,
      maxEntryBytes: MAX_ZIP_TEXT_ENTRY_BYTES,
      maxRequestBytes: MAX_REQUEST_INFLATED_BYTES,
    });
  }
  if (unreadable > 0) {
    console.warn('[chat] skipped an archive attachment', {
      reason: 'entries that do not inflate',
      skippedEntries: unreadable,
    });
  }
}

async function extractZipText(
  data: Buffer,
  budgets: RequestBudgets,
  owner: number
): Promise<string> {
  if (budgets.parse.spent) return '';
  if (declaredArchiveInflatedBytes(data) == null) return '';

  const parts: string[] = [];
  let collected = 0;
  const read = await inflateZipEntriesCapped(
    data,
    isReadableZipTextEntry,
    budgets.inflate,
    async (name, bytes) => {
      if (name.includes('__MACOSX/')) return 'continue';
      const text = await readZipEntryText(
        name,
        bytes,
        budgets.parse,
        budgets.tagWork,
        owner
      );
      if (text == null) return 'continue';
      parts.push(text);
      collected += text.length;
      const enough = collected >= MAX_TEXT_PER_FILE || budgets.parse.spent;
      return enough ? 'stop' : 'continue';
    }
  );
  if (read === 'unreadable') {
    warnSkippedEntries(0, 1);
    return '';
  }
  warnSkippedEntries(read.overCap, read.unreadable);
  return parts.join('\n\n').trim();
}

export class ChatAttachmentUnreadableError extends Error {
  constructor() {
    super('A chat attachment could not be read');
    this.name = 'ChatAttachmentUnreadableError';
  }
}

export class ChatAttachmentBusyError extends Error {
  constructor() {
    super('The conversion lane could not read a chat attachment in time');
    this.name = 'ChatAttachmentBusyError';
  }
}

function isLaneBusyOutcome(err: unknown): boolean {
  return isConversionQueueRefusedError(err);
}

function conversionFailureReason(err: unknown): string {
  if (isConversionChildCrashedError(err)) return 'crashed';
  if (isConversionTimedOutError(err)) return 'timed_out';
  if (isConversionQueueRefusedError(err)) return err.reason;
  return 'failed';
}

async function extractDocxText(
  data: Buffer,
  owner: number,
  budget: ParseBudget,
  tagWork: TagWorkBudget
): Promise<string> {
  if (budget.spent) return '';
  let html: string;
  try {
    html = await runDocxToHtml(data, owner, budget.left);
  } catch (err) {
    if (isWorkerTerminationError(err)) throw err;
    if (isHtmlNestedTooDeeplyError(err) || isHtmlTooLargeToParseError(err)) {
      throw new ChatAttachmentNestedTooDeeplyError();
    }
    const busy = isLaneBusyOutcome(err);
    console.warn(
      '[chat] could not read a docx attachment in the conversion child',
      {
        reason: conversionFailureReason(err),
        outcome: busy ? 'busy' : 'unreadable',
      }
    );
    if (busy) throw new ChatAttachmentBusyError();
    throw new ChatAttachmentUnreadableError();
  }
  return htmlToText(
    budget.takePrefix(html, MAX_REQUEST_PARSE_CHARS),
    tagWork,
    owner
  );
}

async function extractOne(
  attachment: ChatAttachment,
  budgets: RequestBudgets,
  owner: number
): Promise<string> {
  switch (attachment.mimeType) {
    case ZIP_MIME:
      return extractZipText(attachment.data, budgets, owner);
    case DOCX_MIME:
      return extractDocxText(
        attachment.data,
        owner,
        budgets.parse,
        budgets.tagWork
      );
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
  attachments: ChatAttachment[],
  owner: number
): Promise<ExtractedAttachmentText[]> {
  const out: ExtractedAttachmentText[] = [];
  const budgets: RequestBudgets = {
    parse: new ParseBudget(),
    inflate: new InflateBudget(),
    tagWork: new TagWorkBudget(),
  };

  for (const attachment of attachments) {
    if (!isTextExtractableMime(attachment.mimeType)) continue;
    const raw = (await extractOne(attachment, budgets, owner)).trim();
    if (!raw) continue;
    out.push({
      fileName: attachment.fileName ?? 'attachment',
      text: capText(raw, MAX_TEXT_PER_FILE),
    });
  }

  // Account for shorter sources before sharing the rest of the allowance
  // between long ones. Only the references are sorted, preserving prompt order.
  let remaining = MAX_TEXT_TOTAL;
  const shortestFirst = [...out].sort((a, b) => a.text.length - b.text.length);
  for (const [index, source] of shortestFirst.entries()) {
    const share = Math.floor(remaining / (out.length - index));
    if (source.text.length > share) {
      source.text = capText(source.text, share - TRUNCATION_MARKER.length);
    }
    remaining -= source.text.length;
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
