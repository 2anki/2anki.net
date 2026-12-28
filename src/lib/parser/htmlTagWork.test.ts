import fs from 'node:fs';
import path from 'node:path';

import {
  MAX_IN_PROCESS_TAG_WORK,
  MAX_NESTING_LEVELS,
  MAX_PARSABLE_ELEMENTS,
  isHtmlFitToParse,
  isHtmlFitToReadInProcess,
  isHtmlNestedTooDeeplyError,
  refuseHtmlTooLargeToReadInProcess,
  tallyMarkupUpToLimit,
  tallyMarkupUpToTagWorkLimit,
} from './htmlTooLargeToParse';
import {
  pageOverTagWork,
  pageOverTagWorkInEndTags,
} from '../../test/fakes/nestedHtml';
import { CENSUS_MAX_HTML_CHARS } from '../../infrastracture/adapters/fileConversion/documentStructureCensus';

const MARGIN_AT_THE_READING_CAP = 10;
const MARGIN_AT_THE_ELEMENT_LIMIT = 1.5;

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

describe('isHtmlFitToReadInProcess', () => {
  it.each([
    ['start tags', pageOverTagWork()],
    ['end tags that close nothing', pageOverTagWorkInEndTags()],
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
