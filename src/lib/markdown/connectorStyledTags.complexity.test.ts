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

const countMatches = (html: string, pattern: RegExp): number =>
  html.match(pattern)?.length ?? 0;

const NESTED_SIZE = 40_000;
const TYPED_TAG_BUDGET = 512;

const openerBacks = [
  'details',
  'summary',
  'rt',
  'rp',
  'rb',
  'b',
  'ruby',
  'code',
] as const;

describe('card-safe tags typed in text in linear time', () => {
  it.each(openerBacks)(
    'renders nested <%s> openers with no marks',
    (tag) => {
      const input = `<${tag}>`.repeat(NESTED_SIZE);
      const { output, elapsedMs } = timed(() => markdownToHTML(input));

      expect(countMatches(output, new RegExp(`<${tag}>`, 'g'))).toBe(
        TYPED_TAG_BUDGET
      );
      expect(countMatches(output, new RegExp(`&lt;${tag}&gt;`, 'g'))).toBe(
        NESTED_SIZE - TYPED_TAG_BUDGET
      );
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    },
    60_000
  );

  it('renders nested <details> openers inline', () => {
    const input = '<details>'.repeat(NESTED_SIZE);
    const { output, elapsedMs } = timed(() => markdownToInlineHTML(input));

    expect(countMatches(output, /<details>/g)).toBe(TYPED_TAG_BUDGET);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 60_000);

  it('renders <details> openers spread over many paragraphs', () => {
    const paragraph = `${'<details>'.repeat(200)}\n\n`;
    const input = paragraph.repeat(NESTED_SIZE / 200);
    const { output, elapsedMs } = timed(() => markdownToHTML(input));

    expect(countMatches(output, /<details>/g)).toBe(TYPED_TAG_BUDGET);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 60_000);

  it('keeps the subdeck back of nested <details> openers in linear time', () => {
    const back = '<details>'.repeat(NESTED_SIZE);
    const started = performance.now();
    const [deck] = buildSubdeckDecks([
      { deck: 'Big', cards: [{ front: 'Question', back }] },
    ]);
    const elapsedMs = performance.now() - started;

    const [note] = deck.cards;
    expect(countMatches(note.back, /<details>/g)).toBe(TYPED_TAG_BUDGET);
    expect(countMatches(note.back, /&lt;details&gt;/g)).toBe(
      NESTED_SIZE - TYPED_TAG_BUDGET
    );
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 60_000);

  it('keeps 600 pre blocks in one paragraph in linear time', () => {
    const body = '<b><i><u><s>x'.repeat(65);
    const back = `<pre>${body}</pre>`.repeat(600);
    const started = performance.now();
    const [deck] = buildSubdeckDecks([
      { deck: 'Big', cards: [{ front: 'Question', back }] },
    ]);
    const elapsedMs = performance.now() - started;

    const [note] = deck.cards;
    expect(countMatches(note.back, /x/g)).toBe(600 * 65);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  }, 60_000);
});

const flatDocuments = [
  ['paragraphs', 'x\n\n', /<p>x<\/p>/g],
  ['list items', '- x\n', /<li>x<\/li>/g],
] as const;

describe.each(flatDocuments)(
  'markdown upload of %s with no HTML in linear time',
  (_, line, rendered) => {
    it('renders every block', () => {
      const { output, elapsedMs } = timed(() =>
        markdownToHTML(line.repeat(NESTED_SIZE))
      );

      expect(countMatches(output, rendered)).toBe(NESTED_SIZE);
      expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
    }, 60_000);
  }
);

describe('typed tags past the open-element limit', () => {
  const rubyWord = '<ruby>漢<rt>かん</rt></ruby>';
  const wordsWithinBudget = TYPED_TAG_BUDGET / 2;

  it('keeps every ruby word within the limit live', () => {
    const output = markdownToHTML(rubyWord.repeat(wordsWithinBudget));

    expect(countMatches(output, /<ruby>漢<rt>かん<\/rt><\/ruby>/g)).toBe(
      wordsWithinBudget
    );
    expect(countMatches(output, /&lt;/g)).toBe(0);
  });

  it('keeps ruby words past the limit as text', () => {
    const output = markdownToHTML(rubyWord.repeat(wordsWithinBudget + 44));

    expect(countMatches(output, /<ruby>漢<rt>かん<\/rt><\/ruby>/g)).toBe(
      wordsWithinBudget
    );
    expect(
      countMatches(
        output,
        /&lt;ruby&gt;漢&lt;rt&gt;かん&lt;\/rt&gt;&lt;\/ruby&gt;/g
      )
    ).toBe(44);
  });

  it('keeps line breaks past the limit live', () => {
    const output = markdownToHTML(`${'<b>x</b>'.repeat(600)}a<br>b`);

    expect(output).toContain('a<br>b');
  });

  it('closes a details opened at the limit before the next paragraph', () => {
    const output = markdownToHTML(
      `${'<b>x</b>'.repeat(TYPED_TAG_BUDGET - 1)}<details><summary>S</summary>body</details>\n\nafter`
    );
    const $ = load(output);

    expect($('details').length).toBe(1);
    expect($('summary').length).toBe(0);
    expect($('details').text()).toBe('<summary>S</summary>body');
    expect($('details p, details:contains("after")').length).toBe(0);
    expect($('p').last().text()).toBe('after');
  });

  it('closes a details nested in a details at the limit', () => {
    const output = markdownToHTML(
      `${'<b>x</b>'.repeat(TYPED_TAG_BUDGET - 3)}<details><details>a</details>b</details>\n\nafter`
    );
    const $ = load(output);

    expect($('details details').length).toBe(1);
    expect($('details:contains("after")').length).toBe(0);
    expect($('p').last().text()).toBe('after');
  });

  it('keeps details and summary live when both fit the limit', () => {
    const output = markdownToHTML(
      `${'<b>x</b>'.repeat(TYPED_TAG_BUDGET - 2)}<details><summary>S</summary>body</details>\n\nafter`
    );
    const $ = load(output);

    expect($('details > summary').text()).toBe('S');
    expect($('details').text()).toBe('Sbody');
    expect($('details:contains("after")').length).toBe(0);
    expect($('p').last().text()).toBe('after');
  });

  it('closes a ruby word that starts at the last opener and keeps the rest as text', () => {
    const output = markdownToHTML(
      `${'<b>x</b>'.repeat(TYPED_TAG_BUDGET - 1)}${rubyWord}<i>later</i>`
    );
    const $ = load(output);

    expect($('ruby').length).toBe(1);
    expect($('ruby').text()).toBe('漢<rt>かん</rt>');
    expect($('rt').length).toBe(0);
    expect($('i').length).toBe(0);
    expect($('ruby:contains("later")').length).toBe(0);
    expect(visibleText(output)).toContain('<i>later</i>');
  });

  it('keeps a few stray closers live as main did', () => {
    const output = markdownToHTML('A</summary>B');

    expect(output).toBe('<p>A</summary>B</p>\n');
  });

  const STRAY_CLOSERS = 160_000;
  const SCALE_FACTOR = 4;
  const TIMED_RUNS = 3;
  const LINEAR_SCALING_BOUND = 8;

  const renderStrayClosers = (strayClosers: number) =>
    markdownToHTML(
      '<ruby>'.repeat(TYPED_TAG_BUDGET - 1) + '</mark>'.repeat(strayClosers)
    );

  const fastestRenderMs = (strayClosers: number): number =>
    Math.min(
      ...Array.from(
        { length: TIMED_RUNS },
        () => timed(() => renderStrayClosers(strayClosers)).elapsedMs
      )
    );

  it('keeps stray closers past 512 as text', () => {
    const output = renderStrayClosers(STRAY_CLOSERS);

    expect(countMatches(output, /<ruby>/g)).toBe(TYPED_TAG_BUDGET - 1);
    expect(countMatches(output, /<\/mark>/g)).toBe(TYPED_TAG_BUDGET);
    expect(countMatches(output, /&lt;\/mark&gt;/g)).toBe(
      STRAY_CLOSERS - TYPED_TAG_BUDGET
    );
  }, 60_000);

  it('renders stray closers in linear time', () => {
    const smallMs = fastestRenderMs(STRAY_CLOSERS / SCALE_FACTOR);
    const largeMs = fastestRenderMs(STRAY_CLOSERS);

    expect(largeMs / smallMs).toBeLessThan(LINEAR_SCALING_BOUND);
  }, 60_000);

  it('renders ruby words in a mindmap label up to the limit', () => {
    const output = markdownToInlineHTML(rubyWord.repeat(300));

    expect(countMatches(output, /<ruby>漢<rt>かん<\/rt><\/ruby>/g)).toBe(
      wordsWithinBudget
    );
    expect(
      countMatches(
        output,
        /&lt;ruby&gt;漢&lt;rt&gt;かん&lt;\/rt&gt;&lt;\/ruby&gt;/g
      )
    ).toBe(300 - wordsWithinBudget);
  });

  it('keeps event handlers out past the limit', () => {
    const output = markdownToHTML(
      `${rubyWord.repeat(300)}<span class="x" onclick="alert(1)">t</span>`
    );

    expect(load(output)('[onclick]').length).toBe(0);
    expect(visibleText(output)).toContain('onclick="alert(1)"');
  });
});
