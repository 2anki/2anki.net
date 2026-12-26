import { findTag } from './htmlTags';

const OLD_HR_TAG_REGEX = /<hr\b[^>]*>/gi;

function allHrTags(html: string): { start: number; end: number }[] {
  const tags: { start: number; end: number }[] = [];
  let tag = findTag(html, 'hr', 0);
  while (tag !== null) {
    tags.push(tag);
    tag = findTag(html, 'hr', tag.end);
  }
  return tags;
}

describe('findTag for hr', () => {
  it.each([
    '<hr id=answer>',
    '{{FrontSide}}\n<hr id="answer">\n{{Back}}',
    '<HR><Hr/><hr />',
    '<hra><hr-line><hr>',
    '<hr id=answer',
    '<hr <hr id=answer>',
    '<hr\nid=answer\n>tail<hr>',
    'Q<hr id=answer>A<hr>B',
    '',
  ])('finds the tags the regex matched in %j', (html) => {
    const expected = [...html.matchAll(OLD_HR_TAG_REGEX)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }));

    expect(allHrTags(html)).toEqual(expected);
  });

  it('starts the search at the given offset', () => {
    expect(findTag('<hr a><hr b>', 'hr', 1)).toEqual({ start: 6, end: 12 });
  });

  it('scans a field of unclosed hr tags in linear time', () => {
    const hostileField = '<hr'.repeat(200_000);

    const started = performance.now();
    const tags = allHrTags(hostileField);
    const elapsedMs = performance.now() - started;

    expect(tags).toEqual([]);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
