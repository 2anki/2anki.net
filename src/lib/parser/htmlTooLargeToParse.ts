// cheerio's tree costs heap per element far more than per byte of text, so
// a page is measured by its opening tags. Largest count that converted and
// smallest that crashed, one page parsed whole by DeckParser.handleHTML under
// the 1 GB conversion child limit, synthetic pages (2026-12-23):
//   table rows          426,524 converted   about 474,000 crashed
//   toggles             560,728 converted   about 623,000 crashed
//   toggle of toggles   560,732 converted   about 623,000 did not finish
//   short styled lines  310,745 converted   about 466,000 did not finish
// The limit sits under the lowest crash. An unsplittable toggle page between
// it and 560,000 elements is refused though it would have converted, the price
// of never crashing a worker on a table.
// A page or slice above this is refused before cheerio builds its tree, so
// the visitor gets the split-it message instead of a crashed worker.
export const MAX_PARSABLE_HTML_ELEMENTS = 450_000;

const HTML_TOO_LARGE_TO_PARSE = 'HtmlTooLargeToParseError';

export class HtmlTooLargeToParseError extends Error {
  constructor() {
    super(
      `html_too_large_to_parse: over ${MAX_PARSABLE_HTML_ELEMENTS} elements`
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

export function countOpeningTags(html: string, stopAbove: number): number {
  let count = 0;
  let cursor = html.indexOf(LESS_THAN);
  while (cursor !== -1 && count <= stopAbove) {
    if (isAsciiLetter(html.charCodeAt(cursor + 1))) {
      count++;
    }
    cursor = html.indexOf(LESS_THAN, cursor + 1);
  }
  return count;
}

export function refuseHtmlTooLargeToParse(html: string): void {
  const elements = countOpeningTags(html, MAX_PARSABLE_HTML_ELEMENTS);
  if (elements <= MAX_PARSABLE_HTML_ELEMENTS) return;
  console.info('[DeckParser] page too large to parse, refused', {
    bytes: html.length,
    thresholdElements: MAX_PARSABLE_HTML_ELEMENTS,
  });
  throw new HtmlTooLargeToParseError();
}
