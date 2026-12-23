// cheerio's parse5 load is the peak for one page: about 880 bytes of heap per
// element and 16 per character of text, since parse5 grows each text node one
// token at a time. Heap held after the load, synthetic pages (2026-12-23):
//   page                         elements   text chars   held     1 GB child
//   table rows, 36 MB             426,524   32,161,495   885 MB   converted
//   one toggle of toggles, 36 MB  560,732   27,253,073   925 MB   converted
//   table rows, 40 MB             473,768   35,736,291   982 MB   crashed
//   one toggle of toggles, 40 MB  622,647   30,286,908  1028 MB   did not finish
// The limit sits between the largest page that converted and the smallest
// that did not. A page or slice above it is refused before cheerio builds its
// tree, so the visitor gets the split-it message instead of a crashed worker.
export const HEAP_BYTES_PER_ELEMENT = 880;
export const HEAP_BYTES_PER_TEXT_CHARACTER = 16;
export const MAX_PARSE_HEAP_BYTES = 960_000_000;

const HTML_TOO_LARGE_TO_PARSE = 'HtmlTooLargeToParseError';

export class HtmlTooLargeToParseError extends Error {
  constructor() {
    super(
      `html_too_large_to_parse: estimated parse heap over ${MAX_PARSE_HEAP_BYTES} bytes`
    );
    this.name = HTML_TOO_LARGE_TO_PARSE;
  }
}

// The worker serialises errors down to { message, name }, so the parent
// matches the refusal by name.
export function isHtmlTooLargeToParseError(err: unknown): err is Error {
  return err instanceof Error && err.name === HTML_TOO_LARGE_TO_PARSE;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

const LESS_THAN = '<';
const GREATER_THAN = '>';

export function estimateParseHeapBytes(
  html: string,
  stopAbove: number
): number {
  let estimate = 0;
  let textStart = 0;
  while (textStart < html.length && estimate <= stopAbove) {
    const tagStart = html.indexOf(LESS_THAN, textStart);
    const tagEnd =
      tagStart === -1 ? -1 : html.indexOf(GREATER_THAN, tagStart + 1);
    if (tagEnd === -1) {
      return (
        estimate + (html.length - textStart) * HEAP_BYTES_PER_TEXT_CHARACTER
      );
    }
    estimate += (tagStart - textStart) * HEAP_BYTES_PER_TEXT_CHARACTER;
    if (isAsciiLetter(html.charCodeAt(tagStart + 1))) {
      estimate += HEAP_BYTES_PER_ELEMENT;
    }
    textStart = tagEnd + 1;
  }
  return estimate;
}

export function refuseHtmlTooLargeToParse(html: string): void {
  const estimate = estimateParseHeapBytes(html, MAX_PARSE_HEAP_BYTES);
  if (estimate <= MAX_PARSE_HEAP_BYTES) return;
  console.info('[DeckParser] page too large to parse, refused', {
    bytes: html.length,
    thresholdHeapBytes: MAX_PARSE_HEAP_BYTES,
  });
  throw new HtmlTooLargeToParseError();
}
