import * as cheerio from 'cheerio';

import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';
import {
  cannotNestDeeperThan,
  loadCardDocument,
  loadCardFragment,
  replaceWithCardHtml,
} from './loadCardHtml';

interface BuiltNode {
  type: string;
  children?: BuiltNode[];
}

function levelsOf($: cheerio.CheerioAPI): number {
  const pending: [BuiltNode, number][] = [
    [$.root()[0] as unknown as BuiltNode, 0],
  ];
  let deepest = 0;
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    const [node, level] = next;
    if (node.type === 'text') continue;
    deepest = Math.max(deepest, level);
    for (const child of node.children ?? []) pending.push([child, level + 1]);
  }
  return deepest;
}

function nestedDivs(levels: number): string {
  return `${'<div>'.repeat(levels)}x${'</div>'.repeat(levels)}`;
}

describe('cannotNestDeeperThan', () => {
  it.each([
    ['plain divs', '<div>'],
    ['a cell straight in a table', '<table><td>'],
    ['a cell straight in a table in a template', '<template><table><td>'],
    ['nested templates', '<template>'],
    ['a column straight in a table', '<table><td><table><col>'],
    ['formatting closed across a block', '<b><i><div>x</b>'],
    ['formatting reopened by paragraphs', '<b><p>x</p><div>'],
    ['anchors that close their own kind', '<a href=1><b><div><p>x'],
    ['formatting put before a table', '<table><b>'],
    ['html inside an svg', '<svg><desc><div>'],
    ['end tags that make elements', '<div></p></br>'],
  ])('is never surpassed by %s', (_name, shape) => {
    for (const times of [1, 2, 7, 60]) {
      const html = shape.repeat(times);
      for (const $ of [cheerio.load(html), cheerio.load(html, null, false)]) {
        expect(cannotNestDeeperThan(html, levelsOf($) - 1)).toBe(false);
      }
    }
  });

  it('lets an ordinary card through without a parse', () => {
    const card = `<p>text &lt; 3 < 4</p>${'<li><b>item</b></li>'.repeat(100)}`;

    expect(cannotNestDeeperThan(card, MAX_NESTING_LEVELS)).toBe(true);
  });
});

describe('loading card HTML', () => {
  const longFlatCard = '<p>a <b>bold</b> line</p>'.repeat(2_000);

  it('gives the tree cheerio gives', () => {
    expect(loadCardDocument(longFlatCard).html()).toBe(
      cheerio.load(longFlatCard).html()
    );
    expect(loadCardFragment(longFlatCard).html()).toBe(
      cheerio.load(longFlatCard, null, false).html()
    );
  });

  it('refuses a card nested too deeply', () => {
    const html = nestedDivs(MAX_NESTING_LEVELS + 1);

    expect(() => loadCardDocument(html)).toThrow(HtmlNestedTooDeeplyError);
    expect(() => loadCardFragment(html)).toThrow(HtmlNestedTooDeeplyError);
  });

  it('checks a fragment by the rules a fragment is read with', () => {
    const html = `<frameset>${nestedDivs(MAX_NESTING_LEVELS + 1)}`;

    expect(levelsOf(loadCardDocument(html))).toBeLessThan(5);
    expect(() => loadCardFragment(html)).toThrow(HtmlNestedTooDeeplyError);
  });

  it.each([
    ['paragraphs', '<p>x</p>'.repeat(20_000)],
    ['line breaks', '<br>'.repeat(20_000)],
    ['comments', '<!---->'.repeat(20_000)],
    ['text between comments', 'x<!---->'.repeat(10_000)],
    ['paragraphs, 1.6 MB of them', '<p>x</p>'.repeat(200_000)],
  ])(
    'refuses a fragment of so many top-level %s that moving them out of the parser root passes the fragment limit',
    (_label, html) => {
      expect(() => loadCardFragment(html)).toThrow(HtmlNestedTooDeeplyError);
    }
  );

  it('loads a card of thousands of top-level blocks as cheerio does', () => {
    const html = '<p>a <b>bold</b> line</p>'.repeat(7_000);

    expect(loadCardFragment(html).html()).toBe(
      cheerio.load(html, null, false).html()
    );
  });
});

describe('replaceWithCardHtml', () => {
  function pageHolding(inner: string, levelsAround: number) {
    return cheerio.load(
      `${'<div>'.repeat(levelsAround)}<section>${inner}</section>`
    );
  }

  it('puts the markup where the target was', () => {
    const $ = pageHolding('old', 3);

    replaceWithCardHtml($('section'), '<p>new</p><p>text</p>');

    expect($('body').html()).toBe(
      '<div><div><div><p>new</p><p>text</p></div></div></div>'
    );
  });

  it('reads nothing for a target already taken out of the page', () => {
    const $ = pageHolding('old', 3);
    const section = $('section').remove();

    replaceWithCardHtml(section, nestedDivs(MAX_NESTING_LEVELS + 1));

    expect(section.text()).toBe('old');
    expect($('body').text()).toBe('');
  });

  it('refuses markup that takes the page past the limit', () => {
    const $ = pageHolding('old', 600);

    expect(() => replaceWithCardHtml($('section'), nestedDivs(600))).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it.each([
    ['paragraphs', '<p>x</p>'.repeat(20_000)],
    ['comments', '<!---->'.repeat(20_000)],
  ])(
    'refuses markup of so many top-level %s that moving them into the page passes the fragment limit',
    (_label, html) => {
      const $ = pageHolding('old', 3);

      expect(() => replaceWithCardHtml($('section'), html)).toThrow(
        HtmlNestedTooDeeplyError
      );
      expect($('section').text()).toBe('old');
    }
  );

  it('keeps markup no deeper than what it replaces', () => {
    const $ = pageHolding(nestedDivs(600), 600);

    replaceWithCardHtml($('section'), `<p>new</p>${nestedDivs(600)}`);

    expect($('p').text()).toBe('new');
  });
});
