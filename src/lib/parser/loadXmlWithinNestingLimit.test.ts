import * as cheerio from 'cheerio';
import { vi } from 'vitest';

import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';
import { loadXmlWithinNestingLimit } from './loadXmlWithinNestingLimit';

vi.mock('cheerio', async (importOriginal) => {
  const actual = await importOriginal<typeof cheerio>();
  return { ...actual, load: vi.fn(actual.load) };
});

const DEEP = 5_000;

const nested = (levels: number) =>
  `${'<a>'.repeat(levels)}x${'</a>'.repeat(levels)}`;

describe('loadXmlWithinNestingLimit', () => {
  beforeEach(() => {
    vi.mocked(cheerio.load).mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the tree of a document exactly at the limit', () => {
    const $ = loadXmlWithinNestingLimit(nested(MAX_NESTING_LEVELS));

    expect($('a')).toHaveLength(MAX_NESTING_LEVELS);
  });

  it('refuses a document one level past the limit and logs it once', () => {
    const xml = nested(MAX_NESTING_LEVELS + 1);

    expect(() => loadXmlWithinNestingLimit(xml)).toThrow(
      HtmlNestedTooDeeplyError
    );
    expect(vi.mocked(console.info).mock.calls).toEqual([
      [
        '[DeckParser] XML nested too deeply to convert, refused',
        { bytes: xml.length, thresholdLevels: MAX_NESTING_LEVELS },
      ],
    ]);
  });

  it.each([
    ['an empty comment', `<!-->${'<a>'.repeat(DEEP)}`],
    ['an empty comment with a dash', `<!--->${'<a>'.repeat(DEEP)}`],
    ['empty declarations', '<a><!></a>'.repeat(DEEP)],
    ['a quote in an attribute name', `<a =">${'<a>'.repeat(DEEP)}`],
    ['a slash after an end tag name', '<a></a/>'.repeat(DEEP)],
    ['unclosed tags', '<a>'.repeat(DEEP)],
  ])('refuses deep tags the parser opens around %s', (_label, xml) => {
    expect(() => loadXmlWithinNestingLimit(xml)).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it.each([
    ['one level past the limit', nested(MAX_NESTING_LEVELS + 1)],
    ['many unclosed tags', '<a>'.repeat(DEEP)],
    [
      'many unclosed tags, then many unmatched closing tags',
      '<a>'.repeat(DEEP) + '</b>'.repeat(DEEP),
    ],
  ])('refuses %s before cheerio builds a tree', (_label, xml) => {
    expect(() => loadXmlWithinNestingLimit(xml)).toThrow(
      HtmlNestedTooDeeplyError
    );
    expect(cheerio.load).not.toHaveBeenCalled();
  });

  it('refuses a tree that came out deeper than the count', () => {
    const deepTree = cheerio.load(nested(MAX_NESTING_LEVELS + 1), {
      xmlMode: true,
    });
    vi.mocked(cheerio.load).mockReturnValueOnce(deepTree);

    expect(() => loadXmlWithinNestingLimit('<a/>')).toThrow(
      HtmlNestedTooDeeplyError
    );
    expect(console.info).toHaveBeenCalledTimes(1);
  });

  it('accepts a document at the limit with many unmatched closing tags', () => {
    const xml = '<a>'.repeat(MAX_NESTING_LEVELS) + '</b>'.repeat(DEEP);

    expect(loadXmlWithinNestingLimit(xml)('a')).toHaveLength(
      MAX_NESTING_LEVELS
    );
    expect(cheerio.load).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['siblings', `<r>${'<b/>'.repeat(50_000)}</r>`, 50_000],
    ['tags in a comment', `<r><!--${'<b>'.repeat(DEEP)}--><b/></r>`, 1],
    ['tags in CDATA', `<r><![CDATA[${'<b>'.repeat(DEEP)}]]><b/></r>`, 1],
    ['tags in an attribute', `<r t="${'<b>'.repeat(DEEP)}"><b/></r>`, 1],
  ])('accepts %s', (_label, xml, elements) => {
    expect(loadXmlWithinNestingLimit(xml)('b')).toHaveLength(elements);
  });
});
