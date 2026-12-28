import { MAX_NESTING_LEVELS } from '../../lib/parser/htmlTooLargeToParse';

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
