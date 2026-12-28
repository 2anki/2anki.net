import * as cheerio from 'cheerio';

import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
  isHtmlFitToParse,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
  refuseHtmlTooLargeToParse,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';

interface BuiltNode {
  type: string;
  children?: BuiltNode[];
}

const UNCOUNTED_TYPES = new Set(['text', 'directive']);

function levelsCheerioBuilds(html: string): number {
  const pending: [BuiltNode, number][] = [
    [cheerio.load(html).root()[0] as unknown as BuiltNode, 0],
  ];
  let deepest = 0;
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    const [node, level] = next;
    if (UNCOUNTED_TYPES.has(node.type)) continue;
    deepest = Math.max(deepest, level);
    for (const child of node.children ?? []) pending.push([child, level + 1]);
  }
  return deepest;
}

function levelsCounted(html: string): number {
  return tallyMarkupUpToLimit(html).deepestLevel;
}

const MANY = MAX_NESTING_LEVELS * 3;

const flatPages: [string, string][] = [
  ['void elements', '<br><img src="a.png"><hr><input>'.repeat(MANY)],
  [
    'self-closing SVG shapes',
    `<svg>${'<path d="M0 0"/><circle r="1"/>'.repeat(MANY)}</svg>`,
  ],
  ['unclosed paragraphs', '<p>text'.repeat(MANY)],
  ['unclosed list items', `<ul>${'<li>text'.repeat(MANY)}</ul>`],
  ['unclosed definitions', `<dl>${'<dt>term<dd>text'.repeat(MANY)}</dl>`],
  [
    'unclosed table rows and cells',
    `<table>${'<tr><td>a<td>b'.repeat(MANY)}</table>`,
  ],
  ['unclosed options', `<select>${'<option>a'.repeat(MANY)}</select>`],
  ['tags in a comment', `<!-- ${'<div>'.repeat(MANY)} --><p>text</p>`],
  ['tags in a script', `<script>var a = "${'<div>'.repeat(MANY)}"</script>`],
  ['tags in a style', `<style>/* ${'<div>'.repeat(MANY)} */</style>`],
  ['tags in a textarea', `<textarea>${'<div>'.repeat(MANY)}</textarea>`],
  ['tags in an attribute', `<p title="${'<div>'.repeat(MANY)}">text</p>`],
  [
    'attributes holding greater-than signs',
    '<p title="a > b" data-x=\'</p>\'>text</p>'.repeat(MANY),
  ],
  ['escaped tags', `<pre>${'&lt;div&gt;'.repeat(MANY)}</pre>`],
  ['stray less-than signs', '<p>a < b and c <3 d</p>'.repeat(MANY)],
  ['stray end tags', '</div></b></section>'.repeat(MANY)],
];

const nestedPages: [string, string][] = [
  ['an empty page', ''],
  ['text alone', 'text'],
  ['divs', `${'<div>'.repeat(300)}x${'</div>'.repeat(300)}`],
  ['divs left open', '<div>'.repeat(300)],
  ['lists', `${'<ul><li>x'.repeat(150)}${'</li></ul>'.repeat(150)}`],
  ['tables', '<table><tbody><tr><td>'.repeat(50)],
  ['a comment inside divs', `${'<div>'.repeat(40)}<!-- note -->`],
  ['groups in an svg', `<svg>${'<g>'.repeat(100)}<path/></svg>`],
  ['templates', `${'<template><div>'.repeat(40)}x`],
  ['a deep block before a shallow one', `${'<i>'.repeat(90)}</div><p>x</p>`],
];

const misnestedPages: [string, string][] = [
  ['formatting closed across a div', '<b><i><div>x</b>y'.repeat(60)],
  [
    'an anchor closed across blocks',
    '<a href=1><b><i><u><div><p>x</a>'.repeat(40),
  ],
  ['text put before a table', '<table><u>'.repeat(60)],
  ['formatting reopened by paragraphs', '<i><p>x'.repeat(60)],
  [
    'a bold closed around nested blocks',
    `<b>${'<div>'.repeat(80)}</b>${'<p>x</p>'.repeat(5)}`,
  ],
  ['nobr and anchors that close their own kind', '<nobr><a>'.repeat(60)],
];

describe('the nesting level tallyMarkupUpToLimit counts', () => {
  it.each(flatPages)('stays shallow and exact for %s', (_shape, html) => {
    expect(levelsCounted(html)).toBe(levelsCheerioBuilds(html));
    expect(levelsCounted(html)).toBeLessThan(10);
    expect(() => refuseHtmlTooLargeToParse(html)).not.toThrow();
  });

  it.each(nestedPages)('is the depth cheerio builds for %s', (_shape, html) => {
    expect(levelsCounted(html)).toBe(levelsCheerioBuilds(html));
  });

  it.each(misnestedPages)(
    'is never below the depth cheerio builds for %s',
    (_shape, html) => {
      const built = levelsCheerioBuilds(html);

      expect(levelsCounted(html)).toBeGreaterThanOrEqual(built);
      expect(levelsCounted(html)).toBeLessThanOrEqual(built * 2);
    }
  );

  it('stops parsing once it is past the limit', () => {
    const tally = tallyMarkupUpToLimit('<div>'.repeat(MAX_NESTING_LEVELS * 50));

    expect(tally.deepestLevel).toBe(MAX_NESTING_LEVELS + 1);
    expect(tally.elements).toBeLessThan(MAX_NESTING_LEVELS + 10);
  });
});

describe('refuseHtmlTooLargeToParse on a page nested too deeply', () => {
  const DOCUMENT_LEVELS = 2;

  it('lets a page at the limit through', () => {
    const html = '<div>'.repeat(MAX_NESTING_LEVELS - DOCUMENT_LEVELS);

    expect(() => refuseHtmlTooLargeToParse(html)).not.toThrow();
  });

  it('refuses a page one level over it', () => {
    const html = '<div>'.repeat(MAX_NESTING_LEVELS - DOCUMENT_LEVELS + 1);

    expect(() => refuseHtmlTooLargeToParse(html)).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it.each([
    ['at the limit', MAX_NESTING_LEVELS - DOCUMENT_LEVELS, true],
    ['one level over it', MAX_NESTING_LEVELS - DOCUMENT_LEVELS + 1, false],
  ])('isHtmlFitToParse answers for a page %s', (_label, levels, fits) => {
    expect(isHtmlFitToParse('<div>'.repeat(levels))).toBe(fits);
  });
});

describe('isHtmlNestedTooDeeplyError', () => {
  it('recognizes the error after the worker rebuilds it by name', () => {
    const rebuilt = Object.assign(new Error('x'), {
      name: 'HtmlNestedTooDeeplyError',
    });

    expect(isHtmlNestedTooDeeplyError(rebuilt)).toBe(true);
    expect(isHtmlTooLargeToParseError(rebuilt)).toBe(false);
  });

  it('leaves other errors alone', () => {
    expect(isHtmlNestedTooDeeplyError(new Error('x'))).toBe(false);
    expect(isHtmlNestedTooDeeplyError(null)).toBe(false);
  });
});
