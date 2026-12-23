import * as cheerio from 'cheerio';

import {
  ATTRIBUTES_A_COPY_HOLDS_FREE,
  HEAP_BYTES_PER_SHORT_RUN_CHARACTER,
  HtmlTooLargeToParseError,
  MAX_PARSABLE_ELEMENTS,
  MAX_PARSE_HEAP_BYTES,
  heapBytesOf,
  isHtmlTooLargeToParseError,
  refuseHtmlTooLargeToParse,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';

const DOCUMENT_ELEMENTS = 3;

function elementsCheerioBuilds(html: string): number {
  return cheerio.load(html)('*').length - DOCUMENT_ELEMENTS;
}

const fiftyBoldOpenings = Array.from(
  { length: 50 },
  (_, n) => `<b id="${n}">`
).join('');

function elements(count: number): string {
  return '<b>x</b>'.repeat(count);
}

function tableRows(count: number): string {
  const notes = 'Notes on the term, written out as a sentence or two. '.repeat(
    4
  );
  return Array.from(
    { length: count },
    (_, n) => `<tr><td>Term ${n}</td><td>${notes}</td></tr>`
  ).join('');
}

function styledSpans(count: number): string {
  const style = 'color:rgba(68,131,97,1);font-weight:600;'.repeat(25);
  return Array.from(
    { length: count },
    (_, n) => `<span style="${style}" class="highlight-teal">${n}</span>`
  ).join('');
}

function styledLines(count: number): string {
  const style = 'color:rgba(68,131,97,1);font-weight:600;'.repeat(25);
  return Array.from(
    { length: count },
    (_, n) =>
      `<p><span style="${style}" class="highlight-teal">Short line ${n}</span> of <mark class="highlight-red_background">notes</mark></p>`
  ).join('');
}

function distinctBoldOpenings(count: number): string {
  return Array.from({ length: count }, (_, n) => `<b id=${n}>`).join('');
}

function boldsReopenedByParagraphs(paragraphs: number): string {
  return `<div>${distinctBoldOpenings(300)}</div>${'<p>x</p>'.repeat(paragraphs)}`;
}

const rawTextHidings: [string, (payload: string) => string][] = [
  ['a script', (payload) => `<script><!--</script>${payload}-->`],
  ['a style', (payload) => `<style><!--</style>${payload}-->`],
  ['a title', (payload) => `<title><!--</title>${payload}-->`],
  ['an xmp', (payload) => `<xmp><!--</xmp>${payload}-->`],
  ['an iframe', (payload) => `<iframe><!--</iframe>${payload}-->`],
  ['a noembed', (payload) => `<noembed><!--</noembed>${payload}-->`],
  ['a noframes', (payload) => `<noframes><!--</noframes>${payload}-->`],
  ['a noscript', (payload) => `<noscript><!--</noscript>${payload}-->`],
  ['an upper-case script', (payload) => `<SCRIPT><!--</ScRiPt >${payload}-->`],
  ['a textarea', (payload) => `<textarea><x title="</textarea>${payload}">`],
  [
    'a title holding a quote',
    (payload) => `<title><x title='</title>${payload}'>`,
  ],
];

function boldsWithAttributes(attributes: number, paragraphs: number): string {
  const names = Array.from({ length: attributes }, (_, n) => `a${n}`).join(' ');
  const bolds = Array.from(
    { length: 20 },
    (_, n) => `<b id=${n} ${names}>`
  ).join('');
  return `<div>${bolds}</div>${'<p>x</p>'.repeat(paragraphs)}`;
}

function attributesCheerioBuildsOnBolds(html: string): {
  bolds: number;
  attributes: number;
} {
  const bolds = cheerio.load(html)('b').toArray();
  return {
    bolds: bolds.length,
    attributes: bolds.reduce(
      (sum, bold) => sum + Object.keys(bold.attribs).length,
      0
    ),
  };
}

function charactersScannedBy(page: string): {
  html: string;
  count: () => number;
} {
  let scanned = 0;
  const counted = Object.assign(Object(page) as object, {
    charCodeAt(index: number) {
      scanned++;
      return page.charCodeAt(index);
    },
    indexOf(search: string, from = 0) {
      const found = page.indexOf(search, from);
      scanned += (found === -1 ? page.length : found) - from + 1;
      return found;
    },
    startsWith(search: string, at = 0) {
      scanned += search.length;
      return page.startsWith(search, at);
    },
    slice(start?: number, end?: number) {
      const sliced = page.slice(start, end);
      scanned += sliced.length;
      return sliced;
    },
  });
  return { html: counted as unknown as string, count: () => scanned };
}

function refusalOf(html: string): unknown {
  try {
    refuseHtmlTooLargeToParse(html);
  } catch (error) {
    return error;
  }
  return null;
}

describe('tallyMarkupUpToLimit', () => {
  it.each([
    ['<p>one</p><p>two</p>', [2, 2, 0, 2, 6, 0, 0, 10]],
    ['<br><img src="a.png"/><hr />', [3, 0, 1, 0, 0, 0, 0, 25]],
    ['a &lt; b, </p> and <!-- c -->', [3, 3, 0, 9, 15, 0, 0, 12]],
    [
      '<!DOCTYPE html><html><body><div class="x">y</div></body></html>',
      [3, 2, 1, 1, 1, 14, 0, 41],
    ],
    ['plain text', [0, 1, 0, 3, 10, 0, 0, 0]],
    ['text then <b unclosed', [1, 1, 1, 4, 10, 0, 0, 10]],
    ['<p>aaaaaaaaaaaaa b</p>', [1, 1, 0, 2, 2, 13, 0, 5]],
    ['<p>学学学学学学学学学学学学学</p>', [1, 1, 0, 0, 0, 13, 13, 5]],
    ['<b title="aaaaaaaaaaaaaaaaaaaa">x</b>', [1, 1, 1, 1, 1, 20, 0, 14]],
    ['<<b>x</b>', [1, 2, 0, 2, 2, 0, 0, 5]],
    ['a < <b>x</b>', [1, 2, 0, 5, 5, 0, 0, 5]],
    ['<?xml version="1.0"?><b>x</b>', [1, 2, 0, 1, 1, 20, 0, 5]],
    ['<b title="a>b">x</b>', [1, 1, 1, 1, 1, 0, 0, 17]],
    ['<b ="<i>">x</b>', [2, 1, 1, 1, 3, 0, 0, 10]],
    ['<!-- a > b --><b>x</b>', [1, 2, 0, 1, 1, 13, 0, 5]],
    ['<!--><b>x</b>', [1, 2, 0, 1, 1, 0, 0, 9]],
  ])('tallies %s', (html, counts) => {
    const [
      elementCount,
      textNodes,
      attributes,
      shortRuns,
      shortRunCharacters,
      longRunCharacters,
      wideLongRunCharacters,
      tagBytes,
    ] = counts;

    expect(tallyMarkupUpToLimit(html)).toEqual({
      elements: elementCount,
      textNodes,
      attributes,
      shortRuns,
      shortRunCharacters,
      longRunCharacters,
      wideLongRunCharacters,
      tagBytes,
      copiedAttributes: 0,
    });
  });

  it.each([
    ['a stray less-than before a tag', '<<b>x</b>'.repeat(200)],
    ['a spaced less-than before a tag', 'a < <b>x</b>'.repeat(200)],
    [
      'formatting a closed paragraph left open',
      `<p>${fiftyBoldOpenings}</p>${'<p>x</p>'.repeat(200)}`,
    ],
    [
      'formatting a closed div left open',
      `<div><p>${fiftyBoldOpenings}</div>${'<div>x</div>'.repeat(200)}`,
    ],
    [
      'formatting an implied paragraph end left open',
      `<p>${fiftyBoldOpenings}${'<p>x'.repeat(200)}`,
    ],
    [
      'formatting an implied list item end left open',
      `<ul><li>${fiftyBoldOpenings}${'<li>x'.repeat(200)}`,
    ],
    [
      'identical italics reopened',
      `${'<p>'.repeat(200)}${'<i><p>x'.repeat(200)}`,
    ],
    [
      'an anchor closed across blocks',
      '<a href=1><b><i><u><div><p>x</a>'.repeat(200),
    ],
    ['formatting closed across a div', '<b><i><div>x</b>y'.repeat(200)],
    ['tables that close each other', '<table><u>'.repeat(200)],
    ['cells with implied rows', '<table><td>'.repeat(200)],
    ['nobr and anchors that close their own kind', '<nobr><a>'.repeat(200)],
    ['anchors closed inside buttons', '<a><button></a>'.repeat(200)],
    ['stray paragraph ends', '</p>x'.repeat(200)],
    ['unclosed fonts', '<font face="Arial"><p>x</p>'.repeat(200)],
    ['unclosed anchors', '<a href="x">l<p>x</p>'.repeat(200)],
    [
      'Notion paragraphs and lists',
      '<p><strong>a</strong> b <em>c</em></p><ul><li><a href="x">l</a></li></ul>'.repeat(
        200
      ),
    ],
    [
      'Notion bookmarks',
      '<figure><a href="x"><div><div>t</div><div>d</div></div></a></figure>'.repeat(
        200
      ),
    ],
  ])('counts at least the elements cheerio builds for %s', (_shape, html) => {
    expect(tallyMarkupUpToLimit(html).elements).toBeGreaterThanOrEqual(
      elementsCheerioBuilds(html)
    );
  });

  it.each([
    [
      'Notion paragraphs and lists',
      '<p><strong>a</strong> b <em>c</em></p><ul><li><a href="x">l</a></li></ul>'.repeat(
        200
      ),
    ],
    [
      'Notion bookmarks',
      '<figure><a href="x"><div><div>t</div><div>d</div></div></a></figure>'.repeat(
        200
      ),
    ],
    [
      'unclosed fonts, kept to three',
      '<font face="Arial"><p>x</p>'.repeat(200),
    ],
  ])('counts exactly the elements cheerio builds for %s', (_shape, html) => {
    expect(tallyMarkupUpToLimit(html).elements).toBe(
      elementsCheerioBuilds(html)
    );
  });

  it.each(rawTextHidings)(
    'counts the tags after %s that reads like an unclosed comment or quote',
    (_element, wrap) => {
      const page = wrap(boldsReopenedByParagraphs(200));
      const built = elementsCheerioBuilds(page);

      const counted = tallyMarkupUpToLimit(page).elements;

      expect(counted).toBeGreaterThanOrEqual(built);
      expect(counted).toBeLessThan(built * 1.2);
    }
  );

  it.each([
    ['an svg style', '<svg><style><!--</style><b>x</b>--></style></svg>'],
    [
      'an svg style holding tags',
      `<svg><style>${'<b>x</b><p>y</p>'.repeat(50)}</style></svg>`,
    ],
    [
      'a style in an svg foreignObject',
      `<svg><foreignObject><style><!--</style>${boldsReopenedByParagraphs(50)}--></foreignObject></svg>`,
    ],
    [
      'a style after an svg a div closed',
      `<div><svg></div><style><!--</style>${boldsReopenedByParagraphs(50)}-->`,
    ],
    [
      'a style after an svg a paragraph broke out of',
      `<svg><p><style><!--</style>${boldsReopenedByParagraphs(50)}-->`,
    ],
    [
      'a math text with a script',
      `<math><mi><script><!--</script>${boldsReopenedByParagraphs(50)}--></mi></math>`,
    ],
  ])('counts at least the elements cheerio builds for %s', (_shape, html) => {
    expect(tallyMarkupUpToLimit(html).elements).toBeGreaterThanOrEqual(
      elementsCheerioBuilds(html)
    );
  });

  it.each([
    ['an xmp', (payload: string) => `<select><xmp></select>${payload}`],
    ['a style', (payload: string) => `<select><style></select>${payload}`],
    [
      'a style hiding a comment',
      (payload: string) => `<select><style><!--</style></select>${payload}-->`,
    ],
    [
      'a noscript',
      (payload: string) => `<select><noscript></select>${payload}`,
    ],
    ['a title', (payload: string) => `<select><title></select>${payload}`],
    [
      'a plaintext',
      (payload: string) => `<select><plaintext></select>${payload}`,
    ],
    [
      'an iframe in a select in a table',
      (payload: string) =>
        `<table><tr><td><select><iframe></select>${payload}</td></tr></table>`,
    ],
    [
      'a select a table cell closes',
      (payload: string) =>
        `<table><tr><td><select><xmp></td></tr></table>${payload}`,
    ],
  ])('counts the tags after %s a select ignores', (_element, wrap) => {
    const page = wrap(boldsReopenedByParagraphs(200));

    expect(tallyMarkupUpToLimit(page).elements).toBeGreaterThanOrEqual(
      elementsCheerioBuilds(page)
    );
  });

  it.each([
    ['a custom element', 'x-note'],
    ['an object', 'object'],
    ['a legend', 'legend'],
    ['a data element', 'data'],
  ])(
    'counts the tags after an svg the end of %s around it closed',
    (_element, name) => {
      const page = `<${name}><svg></${name}><style><i></i><!--</style>${boldsReopenedByParagraphs(200)}-->`;

      expect(tallyMarkupUpToLimit(page).elements).toBeGreaterThanOrEqual(
        elementsCheerioBuilds(page)
      );
    }
  );

  it('keeps an svg open past the end of an svg element named like an open one', () => {
    const page = `<x-note><svg><x-note></x-note><style><!--</style>${boldsReopenedByParagraphs(200)}--></style></svg></x-note>`;

    expect(tallyMarkupUpToLimit(page).elements).toBeGreaterThanOrEqual(
      elementsCheerioBuilds(page)
    );
  });

  it.each([
    ['xmp', '<xmp>'],
    ['noscript', '<noscript>'],
    ['svg style', '<svg><style>'],
    ['svg xmp', '<svg><xmp>'],
    ['svg script', '<svg><script>'],
    ['svg textarea after a tag', '<svg><b></b><textarea>'],
  ])(
    'scans a page of 50,000 unclosed %s openers in linear work',
    (_shape, opener) => {
      const page = opener.repeat(50_000);
      const scanned = charactersScannedBy(page);

      tallyMarkupUpToLimit(scanned.html);

      expect(scanned.count()).toBeLessThan(page.length * 20);
    }
  );

  it('counts a Notion style header and its paragraphs exactly', () => {
    const page = `<style>
html { -webkit-print-color-adjust: exact; }
* { box-sizing: border-box; }
.page-body > * { margin: 2em 0; }
.toggle > li > details > summary { content: ""; }
a[href^="http"] { color: inherit; }
</style>${'<p><strong>a</strong> b <em>c</em></p>'.repeat(200)}`;

    expect(tallyMarkupUpToLimit(page).elements).toBe(
      elementsCheerioBuilds(page)
    );
  });

  it('counts a script that compares with less-than signs close to what cheerio builds', () => {
    const page = `<script>for (var i = 0; i<n; i++) { if (a<b) { s = "<p>"; } }</script>${'<p>x</p>'.repeat(200)}`;
    const built = elementsCheerioBuilds(page);

    const counted = tallyMarkupUpToLimit(page).elements;

    expect(counted).toBeGreaterThanOrEqual(built);
    expect(counted).toBeLessThanOrEqual(built + 3);
  });

  it('charges the attributes every reopened formatting element copies', () => {
    const page = boldsWithAttributes(100, 500);
    const built = attributesCheerioBuildsOnBolds(page);
    const copies = built.bolds - 20;
    const copiedPastTheFreeOnes =
      built.attributes - 20 * 101 - copies * ATTRIBUTES_A_COPY_HOLDS_FREE;

    expect(tallyMarkupUpToLimit(page).copiedAttributes).toBeGreaterThanOrEqual(
      copiedPastTheFreeOnes
    );
  });

  it('charges nothing for copies of bolds with only an id', () => {
    expect(
      tallyMarkupUpToLimit(boldsWithAttributes(0, 500)).copiedAttributes
    ).toBe(0);
  });

  it('charges the attributes the adoption agency clones', () => {
    const names = Array.from({ length: 100 }, (_, n) => `a${n}`).join(' ');
    const page = `<a href=1 ${names}><div><p>x</a>`.repeat(50);

    expect(tallyMarkupUpToLimit(page).copiedAttributes).toBeGreaterThanOrEqual(
      50 * (101 - ATTRIBUTES_A_COPY_HOLDS_FREE)
    );
  });

  it('scans many empty comments in one pass', () => {
    const tally = tallyMarkupUpToLimit('x<!---->'.repeat(200_000));

    expect(tally).toMatchObject({ elements: 0, textNodes: 400_000 });
  });

  it('stops scanning once it is past the element limit', () => {
    const tally = tallyMarkupUpToLimit(elements(MAX_PARSABLE_ELEMENTS * 2));

    expect(tally.elements).toBe(MAX_PARSABLE_ELEMENTS + 1);
  });
});

describe('refuseHtmlTooLargeToParse', () => {
  it('lets a page at the element limit through', () => {
    expect(refusalOf(elements(MAX_PARSABLE_ELEMENTS))).toBeNull();
  });

  it('refuses a page one element over the element limit', () => {
    const refusal = refusalOf(elements(MAX_PARSABLE_ELEMENTS + 1));

    expect(refusal).toBeInstanceOf(HtmlTooLargeToParseError);
    expect(refusal).toMatchObject({
      name: 'HtmlTooLargeToParseError',
      message: `html_too_large_to_parse: over ${MAX_PARSE_HEAP_BYTES} bytes of estimated parse heap or ${MAX_PARSABLE_ELEMENTS} elements`,
    });
  });

  it('counts the elements behind stray less-than signs', () => {
    const half = elements(MAX_PARSABLE_ELEMENTS / 2);

    expect(refusalOf(`< ${half}<<b>x</b> a < ${half}`)).toBeInstanceOf(
      HtmlTooLargeToParseError
    );
  });

  it('lets through a 500,000 element page with little text', () => {
    expect(refusalOf(elements(500_000))).toBeNull();
  });

  it('refuses a 474,000 element table of rows with notes', () => {
    const table = `<table><tbody>${tableRows(158_000)}</tbody></table>`;
    expect(table.length).toBeGreaterThan(38_000_000);

    expect(refusalOf(table)).toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('lets through a 36 MB table that converts in the 1 GB child', () => {
    const table = `<table><tbody>${tableRows(142_000)}</tbody></table>`;
    expect(table.length).toBeGreaterThan(34_000_000);

    expect(refusalOf(table)).toBeNull();
  });

  it('refuses a page of few elements whose styles outgrow the heap', () => {
    const page = `<p>${styledSpans(35_000)}</p>`;
    const tally = tallyMarkupUpToLimit(page);
    expect(tally.elements).toBeLessThan(MAX_PARSABLE_ELEMENTS / 10);
    expect(tally.attributes).toBeGreaterThan(tally.elements);
    expect(heapBytesOf(tally)).toBeGreaterThan(MAX_PARSE_HEAP_BYTES);

    expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('lets through a 20 MB page of styled lines', () => {
    const page = styledLines(18_000);
    expect(page.length).toBeGreaterThan(20_000_000);

    expect(refusalOf(page)).toBeNull();
  });

  it('refuses a page of styled lines past the child heap', () => {
    const page = styledLines(30_000);

    expect(heapBytesOf(tallyMarkupUpToLimit(page))).toBeGreaterThan(
      MAX_PARSE_HEAP_BYTES
    );
    expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('refuses a small page whose closed paragraphs reopen fifty formatting elements', () => {
    const page = `<p>${fiftyBoldOpenings}</p>${'<p>x</p>'.repeat(18_000)}`;
    expect(page.length).toBeLessThan(200_000);

    expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it.each(rawTextHidings)(
    'refuses a small page whose reopened bolds sit after %s',
    (_element, wrap) => {
      const page = wrap(boldsReopenedByParagraphs(3_100));
      expect(page.length).toBeLessThan(30_000);

      expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
    }
  );

  it('refuses a small page whose reopened bolds copy a hundred attributes each', () => {
    const page = boldsWithAttributes(100, 2_600);
    expect(page.length).toBeLessThan(30_000);

    expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
  });

  it('refuses a page whose text is one long unbroken run', () => {
    const characters = 32_000_000;
    expect(characters * HEAP_BYTES_PER_SHORT_RUN_CHARACTER).toBeLessThan(
      MAX_PARSE_HEAP_BYTES
    );

    expect(refusalOf(`<p>${'a'.repeat(characters)}</p>`)).toBeInstanceOf(
      HtmlTooLargeToParseError
    );
  });

  it('lets a long page of text with few tags through', () => {
    const prose = `<p>${'plain prose. '.repeat(3_000_000)}</p>`;

    expect(refusalOf(prose)).toBeNull();
  });
});

describe('isHtmlTooLargeToParseError', () => {
  it('matches the refusal by name, as the worker passes it to the parent', () => {
    const rebuilt = Object.assign(new Error('html_too_large_to_parse'), {
      name: 'HtmlTooLargeToParseError',
    });

    expect(isHtmlTooLargeToParseError(rebuilt)).toBe(true);
    expect(isHtmlTooLargeToParseError(new Error('other'))).toBe(false);
    expect(isHtmlTooLargeToParseError('HtmlTooLargeToParseError')).toBe(false);
  });
});
