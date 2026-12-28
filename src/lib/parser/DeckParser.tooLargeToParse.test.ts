import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import {
  HtmlTooLargeToParseError,
  MAX_PARSABLE_ELEMENTS,
  MAX_PARSE_HEAP_BYTES,
  heapBytesOf,
  refuseHtmlTooLargeToParse,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';
import {
  SPLIT_HTML_ABOVE_BYTES,
  SPLIT_HTML_CHUNK_BYTES,
} from './splitLargeHtml';

vi.mock('cheerio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('cheerio')>();
  const { refuseHtmlTooLargeToParse } = await import('./htmlTooLargeToParse');
  return {
    ...actual,
    load: (...args: Parameters<typeof actual.load>) => {
      const [content] = args;
      if (typeof content === 'string') {
        try {
          refuseHtmlTooLargeToParse(content);
        } catch {
          throw new Error('cheerio was handed a tree too large for the heap');
        }
      }
      return actual.load(...args);
    },
  };
});

beforeEach(() => setupTests());

const OVER_THE_LIMIT = MAX_PARSABLE_ELEMENTS + 10_000;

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

function tableOfRows(rows: number): string {
  const notes = 'Notes on the term, written out as a sentence or two. '.repeat(
    4
  );
  const body = Array.from(
    { length: rows },
    (_, n) => `<tr><td>Term ${n}</td><td>${notes}</td></tr>`
  ).join('');
  return `<table class="collection-content"><thead><tr><th>Name</th><th>Notes</th></tr></thead><tbody>${body}</tbody></table>`;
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

describe(
  'DeckParser on a page too large to parse',
  { timeout: 120_000 },
  () => {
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

    it('converts a 500,000 element page whose bulk is one toggle', () => {
      const html = page(toggle(1, denseNotes(500_000)));

      const cards = parse([{ name: 'notes.html', contents: html }]).payload[0]
        .cards;

      expect(cards).toHaveLength(1);
      expect(cards[0].name).toContain('Question 1');
      expect(cards[0].back.split('<b>x</b>')).toHaveLength(500_001);
    });

    it('refuses a 474,000 element table, which the split cannot cut', () => {
      const html = page(tableOfRows(158_000));
      expect(html.length).toBeGreaterThan(38_000_000);

      expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
        HtmlTooLargeToParseError
      );
    });

    it('refuses a toggle of few elements whose styles outgrow the heap', () => {
      const style = 'color:rgba(68,131,97,1);font-weight:600;'.repeat(25);
      const lines = Array.from(
        { length: 35_000 },
        (_, n) =>
          `<p><span style="${style}" class="highlight-teal">Line ${n}</span></p>`
      ).join('');
      const html = page(toggle(1, lines));
      const tally = tallyMarkupUpToLimit(html);
      expect(tally.elements).toBeLessThan(MAX_PARSABLE_ELEMENTS / 10);
      expect(heapBytesOf(tally)).toBeGreaterThan(MAX_PARSE_HEAP_BYTES);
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

    it('reads the same string the parser reads with the no-underline setting', () => {
      const html = page(
        `<!-- --border-bottom:0.05em solid>${denseNotes(OVER_THE_LIMIT)}`
      );
      expect(() => refuseHtmlTooLargeToParse(html)).not.toThrow();

      expect(() =>
        parse([{ name: 'notes.html', contents: html }], {
          'no-underline': 'true',
        })
      ).toThrow(HtmlTooLargeToParseError);
    });

    it('converts a page whose large toggle follows smaller ones', () => {
      const smallCount = 72;
      const smalls = Array.from({ length: smallCount }, (_, i) =>
        toggle(i, denseNotes(10_000))
      ).join('');
      const large = toggle(smallCount, denseNotes(800_000));
      const html = page(`${smalls}${large}`);
      expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);
      expect(smalls.length).toBeLessThan(SPLIT_HTML_CHUNK_BYTES);
      expect(() => refuseHtmlTooLargeToParse(large)).not.toThrow();
      expect(() => refuseHtmlTooLargeToParse(html)).toThrow(
        HtmlTooLargeToParseError
      );

      const fronts = parse([
        { name: 'notes.html', contents: html },
      ]).payload[0].cards.map((card) => card.name);

      expect(fronts).toHaveLength(smallCount + 1);
      expect(fronts[0]).toContain('Question 0');
      expect(fronts[smallCount]).toContain(`Question ${smallCount}`);
    });

    it('still converts a page whose toggles each fit, split across slices', () => {
      const cardCount = 30;
      const back = denseNotes(Math.ceil(OVER_THE_LIMIT / cardCount));
      const body = Array.from({ length: cardCount }, (_, i) =>
        toggle(i, back)
      ).join(prose(400_000));
      const html = page(body);
      expect(() => refuseHtmlTooLargeToParse(html)).toThrow(
        HtmlTooLargeToParseError
      );
      expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);

      const fronts = parse([
        { name: 'notes.html', contents: html },
      ]).payload[0].cards.map((card) => card.name);

      expect(fronts).toHaveLength(cardCount);
      expect(fronts[0]).toContain('Question 0');
      expect(fronts[cardCount - 1]).toContain(`Question ${cardCount - 1}`);
    });
  }
);
