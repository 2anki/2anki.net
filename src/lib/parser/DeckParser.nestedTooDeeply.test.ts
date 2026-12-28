import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';
import { SPLIT_HTML_ABOVE_BYTES } from './splitLargeHtml';

beforeEach(() => setupTests());

function toggle(front: string, back: string): string {
  return `<ul class="toggle"><li><details><summary>${front}</summary>${back}</details></li></ul>`;
}

function page(body: string): string {
  return `<!DOCTYPE html><html><head><title>Notes</title></head><body><article class="page sans"><header><h1 class="page-title">Notes</h1></header><div class="page-body">${body}</div></article></body></html>`;
}

function nestedDivs(levels: number): string {
  return `${'<div>'.repeat(levels)}innermost${'</div>'.repeat(levels)}`;
}

function nestedToggles(count: number): string {
  let nested = '<p>innermost</p>';
  for (let n = count; n > 0; n--) nested = toggle(`Question ${n}`, nested);
  return nested;
}

function nestedLists(count: number): string {
  return `${'<ul><li>point'.repeat(count)}${'</li></ul>'.repeat(count)}`;
}

function parse(
  files: { name: string; contents: string }[],
  settings: Record<string, string> = {}
): DeckParser {
  return new DeckParser({
    name: files[0].name,
    settings: new CardOption({ cherry: 'false', ...settings }),
    files,
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function cardsOf(html: string) {
  return parse([{ name: 'notes.html', contents: html }]).payload[0].cards;
}

const LEVELS_AROUND_THE_BACK = tallyMarkupUpToLimit(
  page(toggle('Question', nestedDivs(0)))
).deepestLevel;

function pageOfLevels(levels: number): string {
  return page(
    toggle('Question', nestedDivs(levels - LEVELS_AROUND_THE_BACK + 1))
  );
}

describe('DeckParser on a page nested too deeply', () => {
  it('refuses a page one level over the limit', () => {
    const html = pageOfLevels(MAX_NESTING_LEVELS + 1);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it('converts a page exactly at the limit', () => {
    const html = pageOfLevels(MAX_NESTING_LEVELS);
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBe(MAX_NESTING_LEVELS);

    const cards = cardsOf(html);

    expect(cards).toHaveLength(1);
    expect(cards[0].back).toContain('innermost');
  });

  it('refuses a sub page nested too deeply', () => {
    const main = page(
      `${toggle('Question', 'Answer')}<figure class="link-to-page"><a href="Chapter%20one.html">Chapter one</a></figure>`
    );

    expect(() =>
      parse([
        { name: 'notes.html', contents: main },
        {
          name: 'Chapter one.html',
          contents: pageOfLevels(MAX_NESTING_LEVELS + 1),
        },
      ])
    ).toThrow(HtmlNestedTooDeeplyError);
  });

  it('refuses a deep toggle in a page large enough to split', () => {
    const prose = `<p>${'a plain sentence of prose. '.repeat(40)}</p>`;
    const filler = prose.repeat(Math.ceil(7_000_000 / prose.length));
    const html = page(
      `${filler}${toggle('Question', nestedDivs(MAX_NESTING_LEVELS))}${filler}`
    );
    expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlNestedTooDeeplyError
    );
  }, 60_000);

  it.each([
    [
      'the path clean-up opens a comment',
      '<!-- <path d="-\n->" ',
      {} as Record<string, string>,
    ],
    [
      'the no-underline setting opens a comment',
      '<!-- --border-bottom:0.05em solid>',
      { 'no-underline': 'true' },
    ],
  ])('reads the same string the parser reads when %s', (_name, start, set) => {
    const html = page(`${start}${'<div>'.repeat(5_000)}`);
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(
      MAX_NESTING_LEVELS
    );

    expect(() => parse([{ name: 'notes.html', contents: html }], set)).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it('converts toggles nested 200 deep', () => {
    expect(cardsOf(page(nestedToggles(200)))[0].back).toContain('innermost');
  });

  it('converts a list nested 200 deep', () => {
    const cards = cardsOf(page(toggle('Question', nestedLists(200))));

    expect(cards).toHaveLength(1);
    expect(cards[0].back.split('point')).toHaveLength(201);
  });

  it.each([
    ['list items', '<ul>', '<li>an item', '</ul>'],
    ['paragraphs', '', '<p>a paragraph', ''],
    ['table rows', '<table>', '<tr><td>a cell', '</table>'],
    ['line breaks', '', 'a line<br>', ''],
  ])('converts 5,000 unclosed %s side by side', (_name, open, item, close) => {
    const cards = cardsOf(
      page(toggle('Question', `${open}${item.repeat(5_000)}${close}`))
    );

    expect(cards).toHaveLength(1);
  });
});
