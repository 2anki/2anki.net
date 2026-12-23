import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  HtmlTooLargeToParseError,
  MAX_PARSABLE_HTML_ELEMENTS,
  countOpeningTags,
} from './htmlTooLargeToParse';
import { SPLIT_HTML_ABOVE_BYTES } from './splitLargeHtml';

vi.mock('cheerio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('cheerio')>();
  const { MAX_PARSABLE_HTML_ELEMENTS: limit, countOpeningTags: count } =
    await import('./htmlTooLargeToParse');
  return {
    ...actual,
    load: (...args: Parameters<typeof actual.load>) => {
      const [content] = args;
      if (typeof content === 'string' && count(content, limit) > limit) {
        throw new Error('cheerio was handed a tree too large for the heap');
      }
      return actual.load(...args);
    },
  };
});

beforeEach(() => setupTests());

const OVER_THE_LIMIT = MAX_PARSABLE_HTML_ELEMENTS + 1_000;

function denseNotes(elements: number): string {
  return '<b>x</b>'.repeat(elements);
}

function toggle(n: number, back: string): string {
  return `<ul class="toggle"><li><details><summary>Question ${n}</summary><p>${back}</p></details></li></ul>`;
}

function page(body: string): string {
  return `<!DOCTYPE html><html><head><title>Notes</title></head><body><article class="page sans"><header><h1 class="page-title">Notes</h1></header><div class="page-body">${body}</div></article></body></html>`;
}

function prose(bytes: number): string {
  const paragraph = `<p>${'a plain sentence of prose. '.repeat(40)}</p>`;
  return paragraph.repeat(Math.ceil(bytes / paragraph.length));
}

function parse(files: { name: string; contents: string }[]): DeckParser {
  return new DeckParser({
    name: files[0].name,
    settings: new CardOption({ cherry: 'false' }),
    files,
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

describe('DeckParser on a page too large to parse', { timeout: 60_000 }, () => {
  it('refuses a page below the split size that holds too many elements', () => {
    const html = page(toggle(1, denseNotes(OVER_THE_LIMIT)));
    expect(html.length).toBeLessThan(SPLIT_HTML_ABOVE_BYTES);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlTooLargeToParseError
    );
  });

  it('refuses a split page whose one toggle is too large for a slice', () => {
    const html = page(
      `${prose(7_000_000)}${toggle(1, denseNotes(OVER_THE_LIMIT))}${prose(7_000_000)}`
    );
    expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlTooLargeToParseError
    );
  });

  it('refuses a sub page that holds too many elements', () => {
    const main = page(
      `${toggle(1, 'Answer')}<figure class="link-to-page"><a href="Chapter%20one.html">Chapter one</a></figure>`
    );
    const chapter = page(toggle(2, denseNotes(OVER_THE_LIMIT)));

    expect(() =>
      parse([
        { name: 'notes.html', contents: main },
        { name: 'Chapter one.html', contents: chapter },
      ])
    ).toThrow(HtmlTooLargeToParseError);
  });

  it('still converts a page whose toggles each fit, split across slices', () => {
    const cardCount = 30;
    const back = denseNotes(Math.ceil(OVER_THE_LIMIT / cardCount));
    const body = Array.from({ length: cardCount }, (_, i) =>
      toggle(i, back)
    ).join(prose(400_000));
    const html = page(body);
    expect(countOpeningTags(html, Infinity)).toBeGreaterThan(
      MAX_PARSABLE_HTML_ELEMENTS
    );
    expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);

    const fronts = parse([
      { name: 'notes.html', contents: html },
    ]).payload[0].cards.map((card) => card.name);

    expect(fronts).toHaveLength(cardCount);
    expect(fronts[0]).toContain('Question 0');
    expect(fronts[cardCount - 1]).toContain(`Question ${cardCount - 1}`);
  });
});
