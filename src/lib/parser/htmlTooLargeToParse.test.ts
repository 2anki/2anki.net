import * as cheerio from 'cheerio';

import {
  ATTRIBUTES_AN_ELEMENT_HOLDS_FREE,
  HEAP_BYTES_PER_SHORT_RUN_CHARACTER,
  HtmlTooLargeToParseError,
  MAX_PARSABLE_ELEMENTS,
  MAX_PARSE_HEAP_BYTES,
  heapBytesOf,
  isHtmlTooLargeToParseError,
  pieceHeapCeiling,
  refuseHtmlTooLargeToParse,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';

const DOCUMENT_ELEMENTS = 3;
const PAGE_SIZED_TEST_TIMEOUT_MS = 60_000;

function elementsCheerioBuilds(html: string): number {
  return cheerio.load(html)('*').length;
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

const treeBuilderBypasses: [string, (payload: string) => string][] = [
  [
    'a plaintext a select ignores',
    (payload) => `<select><plaintext></select>${payload}`,
  ],
  [
    'a style after an svg a stray div end leaves open',
    (payload) => `<svg></div><style>${payload}</style>`,
  ],
  [
    'a style hiding a comment after an svg a select ignores',
    (payload) => `<select><svg></select><x><style><x><!--</style>${payload}-->`,
  ],
  [
    'a select end tag at a math integration point',
    (payload) => `<math><mi><select><xmp></select>${payload}`,
  ],
  [
    'a table end tag inside a select in a table',
    (payload) =>
      `<table><tr><td><select></table><style><!--</style>${payload}-->`,
  ],
  [
    'a phrasing end tag that closes an svg',
    (payload) => `<span><svg></span><style><!--</style>${payload}-->`,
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

function tagsWithShortAttributeNames(tags: number): string {
  const letters = [...'abcdefghijklmnopqrstuvwxyz'];
  const names = [
    ...letters,
    ...letters.flatMap((first) => letters.map((second) => first + second)),
  ];
  return `<i ${names.join(' ')}></i>`.repeat(tags);
}

function tenAttributeSpans(count: number): string {
  return Array.from(
    { length: count },
    (_, n) =>
      `<span id="s${n}" class="c" title="t" data-a="1" data-b="2" data-c="3" lang="en" dir="ltr" role="note" tabindex="0">w</span>`
  ).join('');
}

interface CharactersRead {
  read: number;
}

function countedString(text: string, counter: CharactersRead): string {
  const counted = Object.assign(Object(text) as object, {
    charCodeAt(index: number) {
      counter.read++;
      return text.charCodeAt(index);
    },
    startsWith(search: string, at = 0) {
      counter.read += search.length;
      return text.startsWith(search, at);
    },
    substring(start: number, end?: number) {
      const part = text.substring(start, end);
      counter.read += part.length;
      return countedString(part, counter);
    },
  });
  return counted as unknown as string;
}

function refusalOf(html: string): unknown {
  try {
    refuseHtmlTooLargeToParse(html);
  } catch (error) {
    return error;
  }
  return null;
}

const twelveLetters = 'aaaaaaaaaaaa';

function joinedBy(separator: string): (repeats: number) => string {
  return (repeats) => (twelveLetters + separator).repeat(repeats);
}

const ropesTheTokenizerBuilds: [string, (repeats: number) => string][] = [
  ['text joined by character references', joinedBy('&amp;')],
  ['text joined by less-than signs', joinedBy('<')],
  ['a comment holding less-than signs', (n) => `<!--${joinedBy('<')(n)}-->`],
  [
    'an attribute value joined by character references',
    (n) => `<a title="${joinedBy('&amp;')(n)}">x</a>`,
  ],
  [
    'an attribute value joined by apostrophes',
    (n) => `<a title="${joinedBy("'")(n)}">x</a>`,
  ],
  [
    'script text holding less-than signs',
    (n) => `<script>${joinedBy('<')(n)}</script>`,
  ],
];

function inOneToggle(body: string): string {
  return `<ul class="toggle"><li><details open=""><summary>Question</summary>${body}</details></li></ul>`;
}

function base64Of(characters: number): string {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  return alphabet
    .repeat(Math.ceil(characters / alphabet.length))
    .slice(0, characters);
}

const cjkToggle = (paragraphs: number) =>
  inOneToggle(
    Array.from(
      { length: paragraphs },
      (_, n) =>
        `<p>${'学习日本語の文法と漢字を毎日少しずつ覚える'.repeat(100)}${n}</p>`
    ).join('')
  );

const longLinks = (links: number) =>
  inOneToggle(
    Array.from({ length: links }, (_, n) => {
      const url = `https://www.example.com/articles/2024/very-long-article-slug-about-topic-${n}?utm_source=notion`;
      return `<p><a href="${url}">${url}</a></p>`;
    }).join('')
  );

const base64CodeBlock = (characters: number) =>
  inOneToggle(`<pre class="code"><code>${base64Of(characters)}</code></pre>`);

const inlineDataUriImage = (characters: number) =>
  inOneToggle(
    `<figure class="image"><img src="data:image/png;base64,${base64Of(characters)}"/></figure><p>Answer</p>`
  );

const paragraphsOf =
  (sentence: string) =>
  (paragraphs: number): string =>
    inOneToggle(
      Array.from(
        { length: paragraphs },
        (_, n) => `<p>${sentence.repeat(20)}${n}</p>`
      ).join('')
    );

const russianToggle = paragraphsOf(
  'Митохондрии являются энергетическими станциями клетки и производят энергию посредством окислительного фосфорилирования. '
);

const germanToggle = paragraphsOf(
  'Die Donaudampfschifffahrtsgesellschaft veröffentlichte Rechtsschutzversicherungsbedingungen für Krankenversicherungsbeiträge. '
);

const emojiRunToggle = (paragraphs: number) =>
  inOneToggle(
    Array.from(
      { length: paragraphs },
      (_, n) => `<p>${'✅🎉🔥📚🧠💡⭐🚀'.repeat(100)} ${n}</p>`
    ).join('')
  );

const linesOf =
  (line: (n: number) => string) =>
  (lines: number): string =>
    Array.from({ length: lines }, (_, n) => line(n)).join('');

const nbspIndentedCodeBlock = (lines: number) =>
  inOneToggle(
    `<pre class="code"><code>${linesOf(
      (n) =>
        `&nbsp;&nbsp;&nbsp;&nbsp;if&nbsp;(x${n}&nbsp;&gt;&nbsp;0)&nbsp;{&nbsp;return&nbsp;y;&nbsp;}<br/>`
    )(lines)}</code></pre>`
  );

const escapedMarkupCodeBlock = (lines: number) =>
  inOneToggle(
    `<pre class="code"><code class="language-JavaScript">${linesOf(
      (n) =>
        `    &lt;li className=&quot;item-${n}&quot;&gt;&lt;span&gt;{item.name}&lt;/span&gt;&lt;/li&gt;\n`
    )(lines)}</code></pre>`
  );

const nbspProse = (paragraphs: number) =>
  inOneToggle(
    linesOf(
      (n) =>
        `<p>The&nbsp;mitochondria&nbsp;is&nbsp;the&nbsp;powerhouse&nbsp;of&nbsp;the&nbsp;cell,&nbsp;and&nbsp;it&nbsp;produces&nbsp;energy&nbsp;${n}</p>`
    )(paragraphs)
  );

const pagesTheChildConverts: [string, (size: number) => string, number][] = [
  ['a toggle of 16.9 million CJK characters', cjkToggle, 8_000],
  ['a toggle of 15.9 million Russian characters', russianToggle, 6_500],
  ['a toggle of 28.3 million German characters', germanToggle, 11_000],
  ['a toggle of 25.4 million code units of emoji runs', emojiRunToggle, 18_000],
  ['a 25.7 MB page of long links', longLinks, 120_000],
  ['a 26 MB base64 code block', base64CodeBlock, 26_000_000],
  ['a 26 MB inline data URI image', inlineDataUriImage, 26_000_000],
  ['a 29 MB &nbsp;-indented code block', nbspIndentedCodeBlock, 300_000],
  ['a 28.5 MB escaped-markup code block', escapedMarkupCodeBlock, 300_000],
  ['a 28.6 MB page of &nbsp; prose', nbspProse, 200_000],
];

const piecesPastTheCeiling: [string, () => string][] = [
  ['a toggle of 49 million Russian characters', () => russianToggle(20_000)],
  ['a toggle of 32.2 million German characters', () => germanToggle(12_500)],
  ['a 38 MB escaped-markup code block', () => escapedMarkupCodeBlock(400_000)],
  ['a 30 MB page of &nbsp; prose', () => nbspProse(210_000)],
  [
    'a 36 MB table',
    () => `<table><tbody>${tableRows(142_000)}</tbody></table>`,
  ],
  [
    'a 39 MB paragraph of prose',
    () => `<p>${'plain prose. '.repeat(3_000_000)}</p>`,
  ],
];

const pagesTheChildCannotHold: [string, (size: number) => string, number][] = [
  ['a toggle of 21 million CJK characters', cjkToggle, 10_000],
  ['a 32 MB page of long links', longLinks, 150_000],
  ['a 31.5 MB base64 code block', base64CodeBlock, 31_500_000],
  ['a 33 MB inline data URI image', inlineDataUriImage, 33_000_000],
];

describe(
  'tallyMarkupUpToLimit',
  { timeout: PAGE_SIZED_TEST_TIMEOUT_MS },
  () => {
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
        'a math text with a script',
        `<math><mi><script><!--</script>${boldsReopenedByParagraphs(50)}--></mi></math>`,
      ],
      [
        'a Notion style header and its paragraphs',
        `<style>
html { -webkit-print-color-adjust: exact; }
a[href^="http"] { color: inherit; }
</style>${'<p><strong>a</strong> b <em>c</em></p>'.repeat(200)}`,
      ],
      [
        'a script that compares with less-than signs',
        `<script>for (var i = 0; i<n; i++) { if (a<b) { s = "<p>"; } }</script>${'<p>x</p>'.repeat(200)}`,
      ],
    ])('counts exactly the elements cheerio builds for %s', (_shape, html) => {
      expect(tallyMarkupUpToLimit(html).elements).toBe(
        elementsCheerioBuilds(html)
      );
    });

    it.each([...rawTextHidings, ...treeBuilderBypasses])(
      'counts exactly the elements cheerio builds after %s',
      (_shape, wrap) => {
        const page = wrap(boldsReopenedByParagraphs(200));

        expect(tallyMarkupUpToLimit(page).elements).toBe(
          elementsCheerioBuilds(page)
        );
      }
    );

    it.each([
      ['xmp', '<xmp>'],
      ['noscript', '<noscript>'],
      ['svg style', '<svg><style></svg>'],
      ['svg xmp', '<svg><xmp></svg>'],
      ['svg script', '<svg><script></svg>'],
      ['svg textarea after a tag', '<svg><b></b><textarea>'],
    ])(
      'scans a page of 50,000 unclosed %s openers in linear work',
      (_shape, opener) => {
        const page = opener.repeat(50_000);
        const counter: CharactersRead = { read: 0 };

        tallyMarkupUpToLimit(countedString(page, counter));

        expect(counter.read).toBeGreaterThanOrEqual(page.length);
        expect(counter.read).toBeLessThan(page.length * 20);
      }
    );

    it('charges a rope cell for each character of a text run past its first twelve', () => {
      expect(tallyMarkupUpToLimit('<p>aaaaaaaaaaaaaaa b</p>')).toMatchObject({
        textNodes: 1,
        longRunCharacters: 3,
        shortRuns: 3,
        shortRunCharacters: 14,
      });
    });

    it('charges each character outside Latin-1 past the first twelve again', () => {
      expect(
        tallyMarkupUpToLimit('<p>学学学学学学学学学学学学学学学</p>')
      ).toMatchObject({ longRunCharacters: 3, wideLongRunCharacters: 3 });
    });

    it('charges a surrogate pair as one wide character, as parse5 appends one code point', () => {
      expect(tallyMarkupUpToLimit(`<p>${'🎉'.repeat(20)}</p>`)).toMatchObject({
        longRunCharacters: 14,
        wideLongRunCharacters: 14,
      });
    });

    it('charges a long attribute value past its first twelve characters', () => {
      expect(
        tallyMarkupUpToLimit('<b title="aaaaaaaaaaaaaaaaaaaa">x</b>')
      ).toMatchObject({ attributes: 1, longRunCharacters: 8 });
    });

    it('charges the dictionaries of a new element past its free attributes', () => {
      expect(
        tallyMarkupUpToLimit('<p><i a b c d e></i></p>').dictionaryAttributes
      ).toBe(5 - ATTRIBUTES_AN_ELEMENT_HOLDS_FREE);
    });

    it('charges the attributes every bold and reopened copy holds past the free ones', () => {
      const page = boldsWithAttributes(100, 500);
      const built = attributesCheerioBuildsOnBolds(page);
      const pastTheFreeOnes =
        built.attributes - built.bolds * ATTRIBUTES_AN_ELEMENT_HOLDS_FREE;

      expect(tallyMarkupUpToLimit(page).dictionaryAttributes).toBe(
        pastTheFreeOnes
      );
    });

    it('charges no dictionaries for bolds with only an id', () => {
      expect(
        tallyMarkupUpToLimit(boldsWithAttributes(0, 500)).dictionaryAttributes
      ).toBe(0);
    });

    it('charges the attributes the adoption agency clones', () => {
      const names = Array.from({ length: 100 }, (_, n) => `a${n}`).join(' ');
      const page = `<a href=1 ${names}><div><p>x</a>`.repeat(50);

      expect(
        tallyMarkupUpToLimit(page).dictionaryAttributes
      ).toBeGreaterThanOrEqual(
        2 * 50 * (101 - ATTRIBUTES_AN_ELEMENT_HOLDS_FREE)
      );
    });

    it('counts text and comments as their own nodes', () => {
      const tally = tallyMarkupUpToLimit('x<!---->'.repeat(200_000));

      expect(tally).toMatchObject({
        elements: DOCUMENT_ELEMENTS,
        textNodes: 400_000,
      });
    });

    it('stops parsing once it is past the element limit', () => {
      const tally = tallyMarkupUpToLimit(elements(MAX_PARSABLE_ELEMENTS * 2));

      expect(tally.elements).toBe(MAX_PARSABLE_ELEMENTS + 1);
    });
  }
);

describe(
  'refuseHtmlTooLargeToParse',
  { timeout: PAGE_SIZED_TEST_TIMEOUT_MS },
  () => {
    it('lets a page at the element limit through', () => {
      expect(
        refusalOf(elements(MAX_PARSABLE_ELEMENTS - DOCUMENT_ELEMENTS))
      ).toBeNull();
    });

    it('refuses a page one element over the element limit', () => {
      const refusal = refusalOf(
        elements(MAX_PARSABLE_ELEMENTS - DOCUMENT_ELEMENTS + 1)
      );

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

    it('lets through a 28 MB table that converts in the 1 GB child', () => {
      const table = `<table><tbody>${tableRows(115_000)}</tbody></table>`;
      expect(table.length).toBeGreaterThan(28_000_000);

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

    it.each([...rawTextHidings, ...treeBuilderBypasses])(
      'refuses a small page whose reopened bolds sit after %s',
      (_shape, wrap) => {
        const page = wrap(boldsReopenedByParagraphs(4_500));
        expect(page.length).toBeLessThan(45_000);

        expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
      }
    );

    it('refuses a small page whose reopened bolds copy a hundred attributes each', () => {
      const page = boldsWithAttributes(100, 2_600);
      expect(page.length).toBeLessThan(30_000);

      expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
    });

    it('refuses a 16.7 MB page of 8,000 tags with 702 short attribute names each', () => {
      const page = `<p>${tagsWithShortAttributeNames(8_000)}</p>`;
      expect(page.length).toBeLessThan(17_000_000);

      expect(refusalOf(page)).toBeInstanceOf(HtmlTooLargeToParseError);
    });

    it('lets through a 25 MB page of ordinary ten-attribute tags', () => {
      const page = `<p>${tenAttributeSpans(200_000)}</p>`;
      expect(page.length).toBeGreaterThan(24_000_000);

      expect(refusalOf(page)).toBeNull();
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

    it.each(ropesTheTokenizerBuilds)(
      'refuses a page of %s before parse5 builds it',
      (_shape, page) => {
        const html = page(3_000_000);
        expect(pieceHeapCeiling(html)).toBeGreaterThan(MAX_PARSE_HEAP_BYTES);

        expect(refusalOf(html)).toBeInstanceOf(HtmlTooLargeToParseError);
      }
    );

    it.each(pagesTheChildConverts)(
      'estimates %s under the limit',
      (_shape, page, fullSize) => {
        const tenth = page(fullSize / 10);

        expect(pieceHeapCeiling(page(fullSize))).toBeLessThan(
          MAX_PARSE_HEAP_BYTES
        );
        expect(heapBytesOf(tallyMarkupUpToLimit(tenth)) * 10).toBeLessThan(
          MAX_PARSE_HEAP_BYTES
        );
      }
    );

    it.each(pagesTheChildCannotHold)(
      'estimates %s over the limit',
      (_shape, page, fullSize) => {
        const tenth = page(fullSize / 10);

        expect(heapBytesOf(tallyMarkupUpToLimit(tenth)) * 10).toBeGreaterThan(
          MAX_PARSE_HEAP_BYTES
        );
      }
    );

    it('lets a long page of text with few tags through', () => {
      const prose = `<p>${'plain prose. '.repeat(2_200_000)}</p>`;

      expect(refusalOf(prose)).toBeNull();
    });

    it.each(piecesPastTheCeiling)(
      'refuses %s, one piece past the per-character ceiling',
      (_shape, page) => {
        const html = page();
        expect(pieceHeapCeiling(html)).toBeGreaterThan(MAX_PARSE_HEAP_BYTES);

        expect(refusalOf(html)).toBeInstanceOf(HtmlTooLargeToParseError);
      }
    );
  }
);

describe('isHtmlTooLargeToParseError', () => {
  it.each([
    [
      'the refusal rebuilt by name, as the worker passes it to the parent',
      Object.assign(new Error('html_too_large_to_parse'), {
        name: 'HtmlTooLargeToParseError',
      }),
      true,
    ],
    ['an unrelated error', new Error('other'), false],
    ['a bare string holding the name', 'HtmlTooLargeToParseError', false],
  ])('classifies %s', (_shape, value, expected) => {
    expect(isHtmlTooLargeToParseError(value)).toBe(expected);
  });
});
