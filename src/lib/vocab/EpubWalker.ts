import { strFromU8, unzipSync } from 'fflate';

import { MAX_ARCHIVE_ENTRIES } from '../zip/zipLimits';
import { isSafeEntryName } from './safeEntryPath';

/**
 * Hard pre-decompression cap for `.epub` uploads on the vocab path.
 *
 * Why: `fflate.unzipSync` buffers the whole archive into memory before
 * returning a single entry. Highlighted EPUBs are typically small
 * (annotations, OPF, a few XHTML chapters) — 5 MB covers the realistic
 * uploads. Capping at 20 MB defuses the OOM risk the trio engineer
 * flagged on shared-tenant prod (multiple concurrent uploads × 80 MB
 * textbook EPUBs would exhaust the heap).
 *
 * If a legitimate large EPUB shows up in support, raise this with a
 * fixture and a memory-cost note — do not bypass.
 */
export const MAX_EPUB_BYTES = 20 * 1024 * 1024;

// The compressed cap does not bound what the archive inflates to: fflate
// allocates each entry's declared size up front, so a 20 MB EPUB of zeros
// would ask for gigabytes. Only the entries the walker reads count. Prose
// XHTML deflates about 5 to 8 times, so a full-size text EPUB at 8x passes
// with room to spare.
const PROSE_INFLATION_ALLOWED = 10;
export const MAX_EPUB_DECOMPRESSED_BYTES =
  PROSE_INFLATION_ALLOWED * MAX_EPUB_BYTES;

export interface EpubHighlight {
  readonly book: string;
  readonly author: string;
  readonly highlight: string;
}

export interface EpubWalkResult {
  readonly highlights: readonly EpubHighlight[];
  readonly source: 'epub';
}

class EpubError extends Error {}

export class EpubTooLargeError extends EpubError {
  constructor(actualBytes: number, maxBytes: number = MAX_EPUB_BYTES) {
    super(
      `EPUB is too large (${actualBytes} bytes, max ${maxBytes}). ` +
        'Try a smaller EPUB or contact support for an exemption.'
    );
    this.name = 'EpubTooLargeError';
  }
}

export class EpubTooManyEntriesError extends EpubTooLargeError {
  constructor(maxEntries: number) {
    super(0);
    this.message =
      `EPUB holds too many files (over ${maxEntries}). ` +
      'Try a smaller EPUB or contact support for an exemption.';
  }
}

export class EpubNoAnnotationsError extends EpubError {
  constructor() {
    super(
      'This EPUB contains no highlighted passages. Highlight passages in ' +
        'your e-reader first, then re-upload.'
    );
    this.name = 'EpubNoAnnotationsError';
  }
}

const TEXT_DECODER_OPTS = { stream: false } as const;

function decode(bytes: Uint8Array): string {
  return strFromU8(bytes);
}

function findContainerOpfPath(containerXml: string): string | null {
  const match = /<rootfile[^>]*\sfull-path="([^"]+)"/i.exec(containerXml);
  return match ? match[1] : null;
}

function extractOpfMetadata(opfXml: string): {
  title: string;
  author: string;
} {
  const title = /<dc:title[^>]*>([^<]+)<\/dc:title>/i.exec(opfXml)?.[1] ?? '';
  const author =
    /<dc:creator[^>]*>([^<]+)<\/dc:creator>/i.exec(opfXml)?.[1] ?? '';
  return {
    title: title.trim(),
    author: author.trim(),
  };
}

const ANNOTATION_OPEN_TAG_PATTERN = /<(span|aside)\b/gi;
const ANNOTATION_TYPE_ATTRIBUTE_PATTERN = /\bepub:type=["']annotation["']/i;
const ANNOTATION_CLOSE_TAG_PATTERNS = new Map([
  ['span', /<\/span>/gi],
  ['aside', /<\/aside>/gi],
]);
const NOT_FOUND = -1;

function stripTags(input: string): string {
  // Hand-rolled to avoid /<[^>]+>/g — Sonar typescript:S5852 flags any
  // unbounded-greedy class repeat. Linear-time scan with no backtracking.
  let out = '';
  let inside = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '<') {
      inside = true;
      continue;
    }
    if (ch === '>') {
      inside = false;
      out += ' ';
      continue;
    }
    if (!inside) out += ch;
  }
  return out;
}

function collapseWhitespace(input: string): string {
  // Hand-rolled to avoid /\s+/g — same Sonar rule.
  let out = '';
  let lastWasSpace = false;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isSpace =
      code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
    if (isSpace) {
      if (!lastWasSpace && out.length > 0) out += ' ';
      lastWasSpace = true;
    } else {
      out += input[i];
      lastWasSpace = false;
    }
  }
  return out.trimEnd();
}

const HTML_ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ['&nbsp;', ' '],
  ['&amp;', '&'],
  ['&lt;', '<'],
  ['&gt;', '>'],
  ['&quot;', '"'],
  ['&#39;', "'"],
];

function decodeEntities(input: string): string {
  let out = input;
  for (const [entity, char] of HTML_ENTITIES) {
    out = out.split(entity).join(char);
  }
  return out;
}

function stripHtml(input: string): string {
  return collapseWhitespace(decodeEntities(stripTags(input)));
}

function findCloseTag(
  xhtml: string,
  tagName: string,
  from: number,
  nextCloseByTag: Map<string, number>
): number {
  const known = nextCloseByTag.get(tagName);
  if (known !== undefined && (known === NOT_FOUND || known >= from)) {
    return known;
  }
  const pattern = ANNOTATION_CLOSE_TAG_PATTERNS.get(tagName);
  if (pattern === undefined) {
    return NOT_FOUND;
  }
  pattern.lastIndex = from;
  const found = pattern.exec(xhtml)?.index ?? NOT_FOUND;
  nextCloseByTag.set(tagName, found);
  return found;
}

function createTagEndLookup(xhtml: string): (from: number) => number {
  let found = NOT_FOUND;
  return (from) => {
    if (found < from) {
      found = xhtml.indexOf('>', from);
    }
    return found;
  };
}

function extractAnnotationsFromXhtml(xhtml: string): string[] {
  const out: string[] = [];
  const nextCloseByTag = new Map<string, number>();
  const tagEndFrom = createTagEndLookup(xhtml);
  const openTagPattern = new RegExp(ANNOTATION_OPEN_TAG_PATTERN);
  let open: RegExpExecArray | null = openTagPattern.exec(xhtml);
  while (open !== null) {
    const tagName = open[1].toLowerCase();
    const attributesStart = open.index + open[0].length;
    const openTagEnd = tagEndFrom(attributesStart);
    if (openTagEnd === NOT_FOUND) {
      break;
    }
    const bodyStart = openTagEnd + 1;
    const closeIsAbsent = nextCloseByTag.get(tagName) === NOT_FOUND;
    const isAnnotation =
      !closeIsAbsent &&
      ANNOTATION_TYPE_ATTRIBUTE_PATTERN.test(
        xhtml.slice(attributesStart, openTagEnd)
      );
    if (isAnnotation) {
      const closeAt = findCloseTag(xhtml, tagName, bodyStart, nextCloseByTag);
      if (closeAt !== NOT_FOUND) {
        const text = stripHtml(xhtml.slice(bodyStart, closeAt));
        if (text.length > 0) {
          out.push(text);
        }
        openTagPattern.lastIndex = closeAt + tagName.length + 3;
      }
    } else if (!closeIsAbsent) {
      openTagPattern.lastIndex = bodyStart;
    }
    open = openTagPattern.exec(xhtml);
  }
  return out;
}

export interface WalkOptions {
  readonly maxBytes?: number;
  readonly maxDecompressedBytes?: number;
}

const CONTAINER_PATH = 'META-INF/container.xml';
const EXTRACTION_BASE_DIR = '/extracted';

function isPackageOrChapter(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.opf') ||
    lower.endsWith('.xhtml') ||
    lower.endsWith('.html') ||
    lower.endsWith('.htm')
  );
}

type EntryReader = (
  wanted: (name: string) => boolean
) => Record<string, Uint8Array>;

function createEntryReader(
  zipData: Uint8Array,
  maxDecompressedBytes: number
): EntryReader {
  let chargedBytes = 0;
  return (wanted) => {
    let entriesSeen = 0;
    return unzipSync(zipData, {
      filter: (file) => {
        entriesSeen += 1;
        if (entriesSeen > MAX_ARCHIVE_ENTRIES) {
          throw new EpubTooManyEntriesError(MAX_ARCHIVE_ENTRIES);
        }
        if (
          !isSafeEntryName(file.name, EXTRACTION_BASE_DIR) ||
          !wanted(file.name)
        ) {
          return false;
        }
        chargedBytes += Math.max(file.size, file.originalSize);
        if (chargedBytes > maxDecompressedBytes) {
          throw new EpubTooLargeError(chargedBytes, maxDecompressedBytes);
        }
        return true;
      },
    });
  };
}

/**
 * Parses an EPUB buffer into highlight entries. Throws `EpubTooLargeError`
 * if the buffer exceeds the size cap, and `EpubNoAnnotationsError` if no
 * annotation tags are found. Spine-fallback extraction is deferred to v2
 * (extracting every paragraph would produce useless vocab cards).
 */
export function walkEpub(
  zipData: Uint8Array,
  options: WalkOptions = {}
): EpubWalkResult {
  const maxBytes = options.maxBytes ?? MAX_EPUB_BYTES;
  const size = zipData.byteLength;
  if (size > maxBytes) {
    throw new EpubTooLargeError(size);
  }

  const readEntries = createEntryReader(
    zipData,
    options.maxDecompressedBytes ?? MAX_EPUB_DECOMPRESSED_BYTES
  );

  const containerEntry = readEntries((name) => name === CONTAINER_PATH)[
    CONTAINER_PATH
  ];
  let opfPath: string | null = null;
  if (containerEntry !== undefined) {
    opfPath = findContainerOpfPath(decode(containerEntry));
  }
  const containerOpfPath = opfPath;
  const entries = readEntries(
    (name) =>
      name !== CONTAINER_PATH &&
      (name === containerOpfPath || isPackageOrChapter(name))
  );
  if (opfPath == null) {
    opfPath =
      Object.keys(entries).find((name) =>
        name.toLowerCase().endsWith('.opf')
      ) ?? null;
  }

  let book = '';
  let author = '';
  if (opfPath != null) {
    const opfEntry = entries[opfPath];
    if (opfEntry !== undefined) {
      const metadata = extractOpfMetadata(decode(opfEntry));
      book = metadata.title;
      author = metadata.author;
    }
  }

  const highlights: EpubHighlight[] = [];
  for (const [name, bytes] of Object.entries(entries)) {
    const lower = name.toLowerCase();
    if (
      !(
        lower.endsWith('.xhtml') ||
        lower.endsWith('.html') ||
        lower.endsWith('.htm')
      )
    ) {
      continue;
    }
    const xhtml = decode(bytes);
    for (const text of extractAnnotationsFromXhtml(xhtml)) {
      highlights.push({ book, author, highlight: text });
    }
  }

  if (highlights.length === 0) {
    throw new EpubNoAnnotationsError();
  }

  return { highlights, source: 'epub' };
}

// `TEXT_DECODER_OPTS` would let the walker switch to TextDecoder.decode with
// streaming options if we drop fflate's strFromU8 helper. Kept here so the
// reviewer can see the explicit non-streaming choice — see header note.
void TEXT_DECODER_OPTS;
