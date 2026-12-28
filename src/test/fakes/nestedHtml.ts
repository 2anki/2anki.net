import {
  MAX_IN_PROCESS_TAG_WORK,
  MAX_NESTING_LEVELS,
} from '../../lib/parser/htmlTooLargeToParse';

const LEVELS_UNDER_THE_LIMIT = MAX_NESTING_LEVELS - 10;
const TAGS_PAST_THE_TAG_WORK_LIMIT =
  Math.ceil(MAX_IN_PROCESS_TAG_WORK / LEVELS_UNDER_THE_LIMIT) + 100;

function pageInsideDivs(inner: string): string {
  return `<!doctype html><html><body>${nestedDivs(LEVELS_UNDER_THE_LIMIT, inner)}</body></html>`;
}

export function pageOverTagWork(): string {
  return pageInsideDivs('<li>a'.repeat(TAGS_PAST_THE_TAG_WORK_LIMIT));
}

export function pageOverTagWorkInEndTags(): string {
  const spans = '<span>'.repeat(LEVELS_UNDER_THE_LIMIT);
  return `<!doctype html><html><body>${spans}Notes${'</x>'.repeat(TAGS_PAST_THE_TAG_WORK_LIMIT)}</body></html>`;
}

export function pageOverTagWorkInText(): string {
  return `<!doctype html><html><body><b>${'<div>'.repeat(LEVELS_UNDER_THE_LIMIT)}${'a '.repeat(TAGS_PAST_THE_TAG_WORK_LIMIT)}</body></html>`;
}

const CHILDREN_PAST_THE_TAG_WORK_LIMIT =
  Math.ceil(Math.sqrt(2 * MAX_IN_PROCESS_TAG_WORK)) + 100;

export function tagsFosterParentedBeforeATable(
  tags = CHILDREN_PAST_THE_TAG_WORK_LIMIT
): string {
  return `<!doctype html><html><body><table>${'<br>'.repeat(tags)}</body></html>`;
}

export function textFosterParentedBeforeATable(
  tags = CHILDREN_PAST_THE_TAG_WORK_LIMIT
): string {
  return `<!doctype html><html><body><table>${'<br>a'.repeat(tags)}</body></html>`;
}

export function childrenAdoptedOutOfFormatting(
  children = CHILDREN_PAST_THE_TAG_WORK_LIMIT
): string {
  return `<!doctype html><html><body><b><p>${'<br>'.repeat(children)}</b></body></html>`;
}

export function pageOverHalfTheTagWork(innermost: string): string {
  return pageInsideDivs(
    `<p>${innermost}</p>${'<li>'.repeat(Math.floor(TAGS_PAST_THE_TAG_WORK_LIMIT * 0.6))}`
  );
}

export function paragraphWithAttributes(count: number): string {
  const attributes = Array.from({ length: count }, (_unused, n) => `a${n}`);
  return `<!doctype html><html><body><p ${attributes.join(' ')}>Notes</p></body></html>`;
}

export function pageUnderTagWork(innermost: string): string {
  return pageInsideDivs(
    `<p>${innermost}</p>${'<li>'.repeat(Math.floor(TAGS_PAST_THE_TAG_WORK_LIMIT / 4))}`
  );
}

export function nestedDivs(levels: number, innermost = 'innermost'): string {
  return `${'<div>'.repeat(levels)}${innermost}${'</div>'.repeat(levels)}`;
}

export function pageNestedTooDeeply(): string {
  return `<!doctype html><html><head><title>Notes</title></head><body>${nestedDivs(MAX_NESTING_LEVELS)}</body></html>`;
}

export function markdownNestedTooDeeply(): string {
  const spans = MAX_NESTING_LEVELS + 100;
  return `${'*a '.repeat(spans)}b${' b*'.repeat(spans)}`;
}

export function nestedOutlines(levels: number): string {
  return `<?xml version="1.0"?><opml version="2.0"><body>${'<outline text="Topic">'.repeat(levels)}${'</outline>'.repeat(levels)}</body></opml>`;
}

export function formattingDifferingInTheLastAttribute(
  levels = LEVELS_UNDER_THE_LIMIT,
  attributes = 200
): string {
  const shared = Array.from(
    { length: attributes - 1 },
    (_unused, n) => `a${n}`
  ).join(' ');
  const tags = Array.from(
    { length: levels },
    (_unused, n) => `<b ${shared} z="${n}">`
  ).join('');
  return `<!doctype html><html><body>${tags}Notes</body></html>`;
}

export function strayEndTagsPastFormatting(
  formatting = LEVELS_UNDER_THE_LIMIT,
  endTags = TAGS_PAST_THE_TAG_WORK_LIMIT
): string {
  const tags = Array.from(
    { length: formatting },
    (_unused, n) => `<b a="${n}">`
  ).join('');
  return `<!doctype html><html><body><p>${tags}Notes</p>${'</i>'.repeat(endTags)}</body></html>`;
}

const ATTRIBUTES_ON_HELD_FORMATTING = 900;
const HELD_FORMATTING = 3;
const PAIRS_PAST_THE_TAG_WORK_LIMIT =
  Math.ceil(
    MAX_IN_PROCESS_TAG_WORK / (HELD_FORMATTING * ATTRIBUTES_ON_HELD_FORMATTING)
  ) + 100;

export function formattingPairsPastHeldFormatting(
  pairs = PAIRS_PAST_THE_TAG_WORK_LIMIT
): string {
  const attributes = Array.from(
    { length: ATTRIBUTES_ON_HELD_FORMATTING },
    (_unused, n) => `a${n}`
  ).join(' ');
  const held = `<b ${attributes}>`.repeat(HELD_FORMATTING);
  return `<!doctype html><html><body>${held}${'<b></b>'.repeat(pairs)}</body></html>`;
}
