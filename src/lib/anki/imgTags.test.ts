import { findImgTag } from './imgTags';

const OLD_IMG_TAG_REGEX = /<img\b[^>]*?>/gi;

function allImgTags(html: string): { start: number; end: number }[] {
  const tags: { start: number; end: number }[] = [];
  let tag = findImgTag(html, 0);
  while (tag !== null) {
    tags.push(tag);
    tag = findImgTag(html, tag.end);
  }
  return tags;
}

describe('findImgTag', () => {
  it.each([
    '<img src="a.png">',
    '<IMG SRC="a.png"><Img src=b.png>',
    'Q <img src=\'a.png\' alt="x"> and <img src=b.png />',
    '<imgx src="a.png"><img>',
    '<img src="a.png"',
    '<img <img src="a.png">',
    '<img\nsrc="a.png"\n>tail<img/>',
    '<image href="a.png"><img-tag>',
    '',
  ])('finds the tags the regex matched in %j', (html) => {
    const expected = [...html.matchAll(OLD_IMG_TAG_REGEX)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }));

    expect(allImgTags(html)).toEqual(expected);
  });

  it('starts the search at the given offset', () => {
    expect(findImgTag('<img a><img b>', 1)).toEqual({ start: 7, end: 14 });
  });

  it('scans a field of unclosed img tags in linear time', () => {
    const hostileField = '<img'.repeat(200_000);

    const started = performance.now();
    const tags = allImgTags(hostileField);
    const elapsedMs = performance.now() - started;

    expect(tags).toEqual([]);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
