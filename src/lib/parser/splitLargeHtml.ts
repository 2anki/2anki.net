// cheerio holds a markup-dense page as roughly 30 bytes of heap per byte of
// HTML, so a 35 MB export outgrows the 1 GB conversion child before a single
// card is read. Parsing the page in slices keeps one slice's tree alive at a
// time. The heap limit stays where the runtime record put it.
export const SPLIT_HTML_ABOVE_BYTES = 12_000_000;
export const SPLIT_HTML_CHUNK_BYTES = 6_000_000;

// A stray closing tag at the top ends the container early; the rest of the
// page would then be repeated in every slice.
const MAX_SUFFIX_BYTES = 64_000;

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);
const TAG_START = /^<\/?[a-zA-Z]/;
const RAW_TEXT_TAGS = new Set(['script', 'style']);
const PAGE_BODY =
  /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bpage-body\b[^"']*["'][^>]*>/i;
const BODY = /<body\b[^>]*>/i;

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  end: number;
}

function readTag(html: string, start: number): Tag | null {
  const nameMatch = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/.exec(
    html.slice(start, start + 40)
  );
  if (nameMatch == null) {
    return null;
  }
  let quote = '';
  for (let i = start + nameMatch[0].length; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return {
        name: nameMatch[2].toLowerCase(),
        closing: nameMatch[1] === '/',
        selfClosing: html[i - 1] === '/',
        end: i + 1,
      };
    }
  }
  return null;
}

interface TopLevelElement {
  name: string;
  start: number;
  openEnd: number;
  closeName: string | null;
  closeStart: number;
  end: number;
}

interface ContainerScan {
  elements: TopLevelElement[];
  contentEnd: number;
}

function scanTopLevelElements(
  html: string,
  contentStart: number
): ContainerScan | null {
  const elements: TopLevelElement[] = [];
  let open: TopLevelElement | null = null;
  let depth = 0;
  let cursor = contentStart;
  while (cursor < html.length) {
    const lt = html.indexOf('<', cursor);
    if (lt === -1) {
      return null;
    }
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4);
      if (close === -1) {
        return null;
      }
      cursor = close + 3;
      continue;
    }
    if (!TAG_START.test(html.slice(lt, lt + 3))) {
      cursor = lt + 1;
      continue;
    }
    const tag = readTag(html, lt);
    if (tag == null) {
      return null;
    }
    cursor = tag.end;
    if (tag.closing) {
      if (depth === 0) {
        return { elements, contentEnd: lt };
      }
      depth--;
      if (depth === 0 && open != null) {
        elements.push({
          ...open,
          closeName: tag.name,
          closeStart: lt,
          end: tag.end,
        });
        open = null;
      }
    } else if (VOID_TAGS.has(tag.name) || tag.selfClosing) {
      if (depth === 0) {
        elements.push({
          name: tag.name,
          start: lt,
          openEnd: tag.end,
          closeName: null,
          closeStart: tag.end,
          end: tag.end,
        });
      }
    } else {
      if (depth === 0) {
        open = {
          name: tag.name,
          start: lt,
          openEnd: tag.end,
          closeName: null,
          closeStart: tag.end,
          end: tag.end,
        };
      }
      depth++;
      if (RAW_TEXT_TAGS.has(tag.name)) {
        const closeTag = new RegExp(`</${tag.name}`, 'gi');
        closeTag.lastIndex = cursor;
        const close = closeTag.exec(html);
        if (close == null) {
          return null;
        }
        cursor = close.index;
      }
    }
  }
  return null;
}

// Wrappers that carry no card of their own, so their children can sit in
// different slices. A toggle, list item or table stays whole: cutting one
// would split a card's back or a table's rows.
const CUTTABLE_WRAPPERS = new Set(['div', 'section', 'article', 'main']);

interface Wrapper {
  openTag: string;
  name: string;
  start: number;
}

interface Piece {
  start: number;
  end: number;
  wrappers: Wrapper[];
}

// Each level a wrapper is cut at rescans its content, so the depth bound keeps
// the work at a few passes over the page; a real page nests far less deep.
const MAX_CUT_DEPTH = 8;
const MAX_OPEN_TAG_BYTES = 64_000;

function isCuttable(
  element: TopLevelElement,
  depth: number,
  chunkBytes: number
): boolean {
  return (
    depth < MAX_CUT_DEPTH &&
    element.end - element.start > chunkBytes &&
    element.openEnd - element.start <= MAX_OPEN_TAG_BYTES &&
    CUTTABLE_WRAPPERS.has(element.name) &&
    element.closeName === element.name
  );
}

function collectPieces(
  html: string,
  contentStart: number,
  wrappers: Wrapper[],
  chunkBytes: number,
  pieces: Piece[]
): number | null {
  const scan = scanTopLevelElements(html, contentStart);
  if (scan == null) {
    return null;
  }
  let cursor = contentStart;
  for (const element of scan.elements) {
    if (isCuttable(element, wrappers.length, chunkBytes)) {
      const piecesBefore = pieces.length;
      if (element.start > cursor) {
        pieces.push({ start: cursor, end: element.start, wrappers });
      }
      const innerEnd = collectPieces(
        html,
        element.openEnd,
        [
          ...wrappers,
          {
            openTag: html.slice(element.start, element.openEnd),
            name: element.name,
            start: element.start,
          },
        ],
        chunkBytes,
        pieces
      );
      if (innerEnd !== element.closeStart) {
        pieces.length = piecesBefore;
        pieces.push({ start: cursor, end: element.end, wrappers });
      }
    } else {
      pieces.push({ start: cursor, end: element.end, wrappers });
    }
    cursor = element.end;
  }
  if (scan.contentEnd > cursor) {
    pieces.push({ start: cursor, end: scan.contentEnd, wrappers });
  }
  return scan.contentEnd;
}

function renderSlice(html: string, pieces: Piece[]): string {
  let out = '';
  let open: Wrapper[] = [];
  for (const piece of pieces) {
    let shared = 0;
    while (
      shared < open.length &&
      shared < piece.wrappers.length &&
      open[shared].start === piece.wrappers[shared].start
    ) {
      shared++;
    }
    for (let i = open.length - 1; i >= shared; i--) {
      out += `</${open[i].name}>`;
    }
    for (let i = shared; i < piece.wrappers.length; i++) {
      out += piece.wrappers[i].openTag;
    }
    out += html.slice(piece.start, piece.end);
    open = piece.wrappers;
  }
  for (let i = open.length - 1; i >= 0; i--) {
    out += `</${open[i].name}>`;
  }
  return out;
}

function findContainerStart(html: string): number | null {
  const container = PAGE_BODY.exec(html) ?? BODY.exec(html);
  return container == null ? null : container.index + container[0].length;
}

export function splitLargeHtml(
  html: string,
  options: { aboveBytes?: number; chunkBytes?: number } = {}
): string[] | null {
  const aboveBytes = options.aboveBytes ?? SPLIT_HTML_ABOVE_BYTES;
  const chunkBytes = options.chunkBytes ?? SPLIT_HTML_CHUNK_BYTES;
  if (html.length <= aboveBytes) {
    return null;
  }
  const contentStart = findContainerStart(html);
  if (contentStart == null) {
    return null;
  }
  const pieces: Piece[] = [];
  const contentEnd = collectPieces(html, contentStart, [], chunkBytes, pieces);
  if (contentEnd == null) {
    return null;
  }
  const prefix = html.slice(0, contentStart);
  const suffix = html.slice(contentEnd);
  if (suffix.length > MAX_SUFFIX_BYTES) {
    return null;
  }
  const slices: Piece[][] = [];
  let slice: Piece[] = [];
  let sliceBytes = 0;
  for (const piece of pieces) {
    const pieceBytes = piece.end - piece.start;
    if (slice.length > 0 && sliceBytes + pieceBytes > chunkBytes) {
      slices.push(slice);
      slice = [];
      sliceBytes = 0;
    }
    slice.push(piece);
    sliceBytes += pieceBytes;
    if (sliceBytes >= chunkBytes) {
      slices.push(slice);
      slice = [];
      sliceBytes = 0;
    }
  }
  if (slice.length > 0) {
    slices.push(slice);
  }
  if (slices.length < 2) {
    return null;
  }
  return slices.map(
    (pieces) => `${prefix}${renderSlice(html, pieces)}${suffix}`
  );
}
