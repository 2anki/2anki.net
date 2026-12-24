import { strFromU8, unzipSync } from 'fflate';
import * as cheerio from 'cheerio';

import type { ChatAttachment } from './buildAttachmentBlocks';
import { convertDocxToHTML } from '../../infrastracture/adapters/fileConversion/convertDocxToHTML';
import {
  isHiddenFileOrDirectory,
  isHTMLFile,
  isMarkdownFile,
} from '../../lib/storage/checks';
import { MAX_ARCHIVE_ENTRIES } from '../../lib/zip/zipLimits';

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

// This runs in the server process, and fflate allocates each entry's declared
// size before inflating it, so a small zip that declares gigabytes would ask
// the server for gigabytes. Only HTML and Markdown entries are read, and only
// within this budget; the text kept is a few hundred kilobytes at most.
export const MAX_ZIP_TEXT_TOTAL_BYTES = 16 * 1024 * 1024;
export const MAX_ZIP_ENTRY_PARSE_CHARS = 512 * 1024;
export const MAX_REQUEST_PARSE_CHARS = 4 * MAX_ZIP_ENTRY_PARSE_CHARS;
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

function readZipEntryText(
  name: string,
  bytes: Uint8Array,
  budget: ParseBudget
): string | null {
  if (budget.spent) return null;
  const decodePrefix = () =>
    budget.takePrefix(strFromU8(bytes), MAX_ZIP_ENTRY_PARSE_CHARS);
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

class TooManyZipEntries extends Error {}

function readZipTextEntries(data: Buffer): Record<string, Uint8Array> {
  let entriesSeen = 0;
  let chargedBytes = 0;
  return unzipSync(new Uint8Array(data), {
    filter: (file) => {
      entriesSeen += 1;
      if (entriesSeen > MAX_ARCHIVE_ENTRIES) throw new TooManyZipEntries();
      if (!isReadableZipTextEntry(file.name)) return false;
      const allocatedBytes = Math.max(file.size, file.originalSize);
      if (chargedBytes + allocatedBytes > MAX_ZIP_TEXT_TOTAL_BYTES) {
        return false;
      }
      chargedBytes += allocatedBytes;
      return true;
    },
  });
}

function readZipTextEntriesWithinCeiling(
  data: Buffer
): Record<string, Uint8Array> {
  try {
    return readZipTextEntries(data);
  } catch (error: unknown) {
    if (!(error instanceof TooManyZipEntries)) throw error;
    console.warn('[chat] skipped a zip attachment over the entry ceiling', {
      maxEntries: MAX_ARCHIVE_ENTRIES,
    });
    return {};
  }
}

function extractZipText(data: Buffer, budget: ParseBudget): string {
  if (budget.spent) return '';
  const loadedZip = readZipTextEntriesWithinCeiling(data);

  const parts: string[] = [];
  let collected = 0;
  for (const name of Object.keys(loadedZip)) {
    if (collected >= MAX_TEXT_PER_FILE) break;
    if (isUnsafeZipEntryName(name) || name.includes('__MACOSX/')) continue;
    const text = readZipEntryText(name, loadedZip[name], budget);
    if (text == null) continue;
    parts.push(text);
    collected += text.length;
  }
  return parts.join('\n\n').trim();
}

async function extractDocxText(
  data: Buffer,
  budget: ParseBudget
): Promise<string> {
  if (budget.spent) return '';
  const html = await convertDocxToHTML(data);
  return htmlToText(budget.takePrefix(html, MAX_REQUEST_PARSE_CHARS));
}

async function extractOne(
  attachment: ChatAttachment,
  budget: ParseBudget
): Promise<string> {
  switch (attachment.mimeType) {
    case ZIP_MIME:
      return extractZipText(attachment.data, budget);
    case DOCX_MIME:
      return extractDocxText(attachment.data, budget);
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
  const parseBudget = new ParseBudget();

  for (const attachment of attachments) {
    if (!isTextExtractableMime(attachment.mimeType)) continue;
    if (totalBudget <= 0) break;

    const raw = (await extractOne(attachment, parseBudget)).trim();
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
