import * as cheerio from 'cheerio';
import { buildSubdeckDecks } from '../../services/mcp/buildSubdeckDecks';
import { markdownToHTML, markdownToInlineHTML } from '../markdown';
import { markConnectorStyledTags } from './connectorStyledTags';

const GENEROUS_BOUND_MS = 4_000;
const LARGE = 50_000;
const SUBDECK_SIZE = 20_000;

const timed = (render: () => string) => {
  const started = performance.now();
  const output = render();
  return { output, elapsedMs: performance.now() - started };
};

const load = (html: string) => cheerio.load(html, null, false);

const countElements = (html: string, selector: string): number =>
  load(html)(selector).length;

const visibleText = (html: string): string => load(html).root().text().trim();

const unpairedShapes = [
  ['openers with closers of another name', '<div>', '</span>'],
  ['paragraph openers with div closers', '<p>', '</div>'],
] as const;

describe.each(unpairedShapes)(
  'connector tags in linear time: %s',
  (_, opener, closer) => {
    const input = opener.repeat(LARGE) + closer.repeat(LARGE);

    it('keeps every unpaired tag as text in block render', () => {
      const { output, elapsedMs } = timed(() =>
        markdownToHTML(markConnectorStyledTags(input))
      );

      expect(countElements(output, 'div, span')).toBe(0);
      expect(visibleText(output)).toBe(input);
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    }, 30_000);

    it('keeps every unpaired tag as text in inline render', () => {
      const { output, elapsedMs } = timed(() =>
        markdownToInlineHTML(markConnectorStyledTags(input))
      );

      expect(countElements(output, 'div, span, p')).toBe(0);
      expect(visibleText(output)).toBe(input);
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    }, 30_000);
  }
);

describe('restored connector tags per paragraph', () => {
  it('restores the first 256 tags and keeps the rest as text', () => {
    const input = '<span>a</span>'.repeat(LARGE);
    const { output, elapsedMs } = timed(() =>
      markdownToHTML(markConnectorStyledTags(input))
    );

    expect(countElements(output, 'span')).toBe(128);
    expect(visibleText(output)).toBe(
      'a'.repeat(128) + '<span>a</span>'.repeat(LARGE - 128)
    );
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 30_000);
});

describe('connector subdeck build with many unpaired tags', () => {
  it.each(unpairedShapes)(
    'keeps %s as text on the back',
    (_, opener, closer) => {
      const back = opener.repeat(SUBDECK_SIZE) + closer.repeat(SUBDECK_SIZE);
      const started = performance.now();
      const [deck] = buildSubdeckDecks([
        { deck: 'Big', cards: [{ front: 'Question', back }] },
      ]);
      const elapsedMs = performance.now() - started;

      const [note] = deck.cards;
      expect(countElements(note.back, 'div, span')).toBe(0);
      expect(visibleText(note.back)).toBe(back);
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    },
    30_000
  );
});

const deepPreBodies = [
  ['nested divs', (size: number) => `<pre>${'<div>'.repeat(size)}</pre>`],
  [
    'nested pre and p openers',
    (size: number) => `${'<pre><p>'.repeat(size)}</pre>`,
  ],
] as const;

describe.each(deepPreBodies)('connector pre block with %s', (_, build) => {
  it.each([SUBDECK_SIZE, LARGE])(
    'keeps a pre of %i nested tags as text in block render',
    (size) => {
      const input = build(size);
      const { output, elapsedMs } = timed(() =>
        markdownToHTML(markConnectorStyledTags(input))
      );

      expect(countElements(output, 'div, pre')).toBe(0);
      expect(visibleText(output)).toBe(input);
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    },
    60_000
  );

  it('keeps it as text on a subdeck back', () => {
    const back = build(SUBDECK_SIZE);
    const started = performance.now();
    const [deck] = buildSubdeckDecks([
      { deck: 'Big', cards: [{ front: 'Question', back }] },
    ]);
    const elapsedMs = performance.now() - started;

    const [note] = deck.cards;
    expect(countElements(note.back, 'div, pre')).toBe(0);
    expect(visibleText(note.back)).toBe(back);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 60_000);
});
