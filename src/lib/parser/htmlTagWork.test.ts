import fs from 'node:fs';
import path from 'node:path';

import {
  MAX_ATTRIBUTES_PER_TAG,
  MAX_IN_PROCESS_TAG_WORK,
  MAX_NESTING_LEVELS,
  MAX_PARSABLE_ELEMENTS,
  isHtmlFitToParse,
  isHtmlFitToReadInProcess,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
  refuseHtmlFragmentTooLargeToParse,
  refuseHtmlTooLargeToParse,
  refuseHtmlTooLargeToReadInProcess,
  tallyFragmentUpToLimit,
  tallyMarkupUpToLimit,
  tallyMarkupUpToTagWorkLimit,
  TagWorkBudget,
} from './htmlTooLargeToParse';
import {
  childrenAdoptedOutOfFormatting,
  formattingDifferingInTheLastAttribute,
  formattingPairsPastHeldFormatting,
  pageNestedTooDeeply,
  pageOverHalfTheTagWork,
  pageOverTagWork,
  pageOverTagWorkInEndTags,
  pageOverTagWorkInText,
  paragraphWithAttributes,
  strayEndTagsPastFormatting,
  tagsFosterParentedBeforeATable,
  textFosterParentedBeforeATable,
} from '../../test/fakes/nestedHtml';
import { CENSUS_MAX_HTML_CHARS } from '../../infrastracture/adapters/fileConversion/documentStructureCensus';

const MARGIN_AT_THE_READING_CAP = 10;
const MARGIN_AT_THE_ELEMENT_LIMIT = 1.4;

const FIXTURE_DIRECTORIES = [
  path.join(__dirname, '../../test/fixtures'),
  path.join(__dirname, '__fixtures__'),
];

function realFixturePages(): string[] {
  return FIXTURE_DIRECTORIES.flatMap((directory) =>
    fs
      .readdirSync(directory, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.html?$/i.test(name))
      .map((name) => fs.readFileSync(path.join(directory, name), 'utf8'))
  );
}

function tagWorkPerCharacter(html: string): number {
  return tallyMarkupUpToLimit(html).tagWork / html.length;
}

function tagWorkPerElement(html: string): number {
  const tally = tallyMarkupUpToLimit(html);
  return tally.tagWork / tally.elements;
}

function failureOf(read: () => unknown): unknown {
  try {
    return read();
  } catch (error) {
    return error;
  }
}

describe('the tag work of a page', () => {
  it('grows with the nesting level of every start and end tag', () => {
    const shallow = tallyMarkupUpToLimit(
      `<div>${'<p>a</p>'.repeat(100)}</div>`
    );
    const deep = tallyMarkupUpToLimit(
      `${'<div>'.repeat(100)}${'<p>a</p>'.repeat(100)}${'</div>'.repeat(100)}`
    );

    expect(deep.tagWork).toBeGreaterThan(shallow.tagWork * 30);
  });

  it('counts end tags that close nothing', () => {
    const tally = tallyMarkupUpToLimit(
      `${'<span>'.repeat(500)}${'</x>'.repeat(1000)}`
    );

    expect(tally.elements).toBeLessThan(510);
    expect(tally.tagWork).toBeGreaterThan(500 * 1000);
  });

  it('counts text read while a formatting element is open', () => {
    const levels = 500;
    const words = 1000;
    const plain = tallyMarkupUpToLimit(
      `${'<div>'.repeat(levels)}${'a '.repeat(words)}`
    );
    const formatted = tallyMarkupUpToLimit(
      `<b>${'<div>'.repeat(levels)}${'a '.repeat(words)}`
    );

    expect(formatted.tagWork - plain.tagWork).toBeGreaterThan(
      2 * words * levels
    );
  });

  it('counts the attributes a tag already holds as each new one is read', () => {
    const count = 500;
    const tally = tallyMarkupUpToLimit(paragraphWithAttributes(count));

    expect(tally.tagWork).toBeGreaterThan((count * (count - 1)) / 2);
  });

  it('counts the formatting entries each formatting tag is compared with', () => {
    const levels = 100;
    const attributes = 50;
    const tally = tallyMarkupUpToLimit(
      formattingDifferingInTheLastAttribute(levels, attributes)
    );

    expect(tally.tagWork).toBeGreaterThan(
      ((levels * (levels - 1)) / 2) * attributes
    );
  });

  it('counts the formatting entries each end tag looks through', () => {
    const formatting = 100;
    const endTags = 1000;
    const without = tallyMarkupUpToLimit(
      strayEndTagsPastFormatting(formatting, 0)
    );
    const tally = tallyMarkupUpToLimit(
      strayEndTagsPastFormatting(formatting, endTags)
    );

    expect(tally.tagWork - without.tagWork).toBeGreaterThan(
      formatting * endTags
    );
  });

  it('counts the open elements searched for formatting to reopen', () => {
    const formatting = 100;
    const tags = Array.from(
      { length: formatting },
      (_unused, n) => `<b a="${n}">`
    ).join('');
    const reopened = tallyMarkupUpToLimit(
      `<p>${tags}</p>${'<div>'.repeat(formatting)}a`
    );
    const open = tallyMarkupUpToLimit(`${tags}${'<div>'.repeat(formatting)}a`);

    expect(reopened.tagWork - open.tagWork).toBeGreaterThan(
      formatting * formatting
    );
  });

  it.each([
    ['tag', tagsFosterParentedBeforeATable],
    ['run of text', textFosterParentedBeforeATable],
  ])(
    'counts the siblings each %s placed before a table is inserted among',
    (_label, page) => {
      const tags = 2000;
      const tally = tallyMarkupUpToLimit(page(tags));

      expect(tally.tagWork).toBeGreaterThan((tags * (tags - 1)) / 2);
    }
  );

  it('counts the children moved out of a block when formatting closes across it', () => {
    const children = 2000;
    const tally = tallyMarkupUpToLimit(
      childrenAdoptedOutOfFormatting(children)
    );

    expect(tally.tagWork).toBeGreaterThan((children * (children - 1)) / 2);
  });

  it('counts the attributes of the formatting each new formatting tag is checked against', () => {
    const pairs = 1000;
    const tally = tallyMarkupUpToLimit(
      formattingPairsPastHeldFormatting(pairs)
    );

    expect(tally.tagWork).toBeGreaterThan(pairs * 3 * 900);
  });

  it('stops counting once the limit is passed', () => {
    const tenTimesTheLimit = Math.ceil(
      (10 * MAX_IN_PROCESS_TAG_WORK) / MAX_NESTING_LEVELS
    );
    const tally = tallyMarkupUpToTagWorkLimit(
      `${'<div>'.repeat(MAX_NESTING_LEVELS - 10)}${'<li>a'.repeat(tenTimesTheLimit)}`
    );

    expect(tally.tagWork).toBeGreaterThan(MAX_IN_PROCESS_TAG_WORK);
    expect(tally.tagWork).toBeLessThanOrEqual(
      MAX_IN_PROCESS_TAG_WORK + MAX_NESTING_LEVELS + 10
    );
  });
});

describe('the tag work of a fragment', () => {
  it('reads a fragment out of the root element parse5 builds for it', () => {
    const tally = tallyFragmentUpToLimit('<p>x</p>'.repeat(340));

    expect(tally.elements).toBeGreaterThanOrEqual(340);
    expect(tally.elements).toBeLessThan(350);
  });

  it('counts the top-level nodes moved out of the fragment root', () => {
    const nodes = 2000;
    const tally = tallyFragmentUpToLimit('<br>'.repeat(nodes));

    expect(tally.tagWork).toBeGreaterThan((nodes * (nodes - 1)) / 2);
  });

  it('lets every real fixture page through as one fragment', () => {
    for (const page of realFixturePages()) {
      expect(() => refuseHtmlFragmentTooLargeToParse(page)).not.toThrow();
    }
  });
});

describe('isHtmlFitToReadInProcess', () => {
  it.each([
    ['start tags', pageOverTagWork()],
    ['end tags that close nothing', pageOverTagWorkInEndTags()],
    ['words inside formatting', pageOverTagWorkInText()],
    [
      'formatting tags differing in one attribute',
      formattingDifferingInTheLastAttribute(),
    ],
    ['end tags past open formatting', strayEndTagsPastFormatting()],
    ['tags placed before a table', tagsFosterParentedBeforeATable()],
    ['text placed before a table', textFosterParentedBeforeATable()],
    [
      'children moved out of a block by closing formatting',
      childrenAdoptedOutOfFormatting(),
    ],
    [
      'formatting tags checked against formatting of many attributes',
      formattingPairsPastHeldFormatting(),
    ],
  ])('refuses a page whose %s pass the tag work limit', (_label, html) => {
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThanOrEqual(
      MAX_NESTING_LEVELS
    );

    expect(isHtmlFitToReadInProcess(html)).toBe(false);
  });

  it('refuses it as nested too deeply, so readers give the same advice', () => {
    const failure = failureOf(() =>
      refuseHtmlTooLargeToReadInProcess(pageOverTagWork())
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });

  it('spends one budget across the pages of a request', () => {
    const budget = new TagWorkBudget();

    expect(
      isHtmlFitToReadInProcess(pageOverHalfTheTagWork('one'), budget)
    ).toBe(true);
    expect(
      isHtmlFitToReadInProcess(pageOverHalfTheTagWork('two'), budget)
    ).toBe(false);
  });

  it('spends the budget on a refused page, so the next page is refused at once', () => {
    const budget = new TagWorkBudget();

    expect(isHtmlFitToReadInProcess(pageOverTagWork(), budget)).toBe(false);
    expect(budget.left).toBe(0);
    expect(isHtmlFitToReadInProcess('<p>Notes</p>', budget)).toBe(false);
  });

  it('spends the work of a page refused as nested too deeply', () => {
    const budget = new TagWorkBudget();

    expect(isHtmlFitToReadInProcess(pageNestedTooDeeply(), budget)).toBe(false);
    expect(budget.left).toBeLessThan(
      MAX_IN_PROCESS_TAG_WORK - (MAX_NESTING_LEVELS * MAX_NESTING_LEVELS) / 2
    );
  });

  it('reads each of those pages with a budget of its own', () => {
    expect(isHtmlFitToReadInProcess(pageOverHalfTheTagWork('one'))).toBe(true);
    expect(isHtmlFitToReadInProcess(pageOverHalfTheTagWork('two'))).toBe(true);
  });

  it('leaves the conversion child its own limits', () => {
    expect(isHtmlFitToParse(pageOverTagWork())).toBe(true);
  });

  it('reads every real fixture', () => {
    const pages = realFixturePages();
    expect(pages.length).toBeGreaterThan(40);

    expect(pages.filter((html) => !isHtmlFitToReadInProcess(html))).toEqual([]);
  });

  it('leaves the margin for a page as dense as the densest real fixture at the 5 MB reading cap', () => {
    const densest = Math.max(...realFixturePages().map(tagWorkPerCharacter));

    expect(
      densest * CENSUS_MAX_HTML_CHARS * MARGIN_AT_THE_READING_CAP
    ).toBeLessThanOrEqual(MAX_IN_PROCESS_TAG_WORK);
  });

  it('leaves the margin for a page as heavy as the heaviest real fixture at the element limit', () => {
    const heaviest = Math.max(...realFixturePages().map(tagWorkPerElement));

    expect(
      heaviest * MAX_PARSABLE_ELEMENTS * MARGIN_AT_THE_ELEMENT_LIMIT
    ).toBeLessThanOrEqual(MAX_IN_PROCESS_TAG_WORK);
  });

  it('reads the deepest real fixture repeated to the 5 MB reading cap', () => {
    const deepest = realFixturePages().reduce((a, b) =>
      tallyMarkupUpToLimit(a).deepestLevel >=
      tallyMarkupUpToLimit(b).deepestLevel
        ? a
        : b
    );
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(deepest)?.[1] ?? deepest;
    const copies = Math.floor(CENSUS_MAX_HTML_CHARS / body.length);

    expect(
      isHtmlFitToReadInProcess(
        `<html><body>${body.repeat(copies)}</body></html>`
      )
    ).toBe(true);
  });
});

describe('a tag with too many attributes', () => {
  it.each([
    ['the conversion child', refuseHtmlTooLargeToParse],
    ['a reader in the server process', refuseHtmlTooLargeToReadInProcess],
  ])('is refused as too large to parse by %s', (_label, refuse) => {
    const failure = failureOf(() =>
      refuse(paragraphWithAttributes(MAX_ATTRIBUTES_PER_TAG + 1))
    );

    expect(isHtmlTooLargeToParseError(failure)).toBe(true);
  });

  it('is read at the limit', () => {
    expect(
      isHtmlFitToReadInProcess(paragraphWithAttributes(MAX_ATTRIBUTES_PER_TAG))
    ).toBe(true);
  });

  it('leaves every real fixture far under the limit', () => {
    const most = Math.max(
      ...realFixturePages().map(
        (html) => tallyMarkupUpToLimit(html).mostAttributesOnATag
      )
    );

    expect(most * 10).toBeLessThanOrEqual(MAX_ATTRIBUTES_PER_TAG);
  });
});
