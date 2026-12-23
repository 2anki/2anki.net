import {
  HEAP_BYTES_PER_LONG_RUN_CHARACTER,
  HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER,
  HEAP_BYTES_PER_WIDE_PIECE_CHARACTER,
  pieceHeapCeiling,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';

const twelve = 'aaaaaaaaaaaa';
const spacedWords = 'a '.repeat(2_000);
const latin1References =
  '&nbsp;&lt;&gt;&amp;&quot;&apos;&LT;&GT;&AMP;&QUOT;'.repeat(20);
const legacyReferences = '&nbsp&lt&gt&amp&quot&LT&GT&AMP&QUOT&'.repeat(20);
const windows1252References = Array.from(
  { length: 32 },
  (_, n) => `&#x${(0x80 + n).toString(16)};`
).join('');
const nul = String.fromCharCode(0);
const flatPieceLength = 12;

function ropeHeapParse5Builds(html: string): number {
  const tally = tallyMarkupUpToLimit(html);
  return (
    tally.longRunCharacters * HEAP_BYTES_PER_LONG_RUN_CHARACTER +
    tally.wideLongRunCharacters * HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER
  );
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
  });
  return counted as unknown as string;
}

describe('pieceHeapCeiling', () => {
  it.each([
    ['text joined by a character reference', `<p>${twelve}&amp;${twelve}</p>`],
    [
      'text joined by a less-than that opens no tag',
      `<p>${twelve}<1${twelve}</p>`,
    ],
    ['text joined by an empty end tag', `<p>${twelve}</>${twelve}</p>`],
    ['a comment holding tags and spaces', `<!--${twelve} <b> ${twelve}-->`],
    [
      'a quoted attribute value holding references, quotes and spaces',
      `<a title="${twelve} &amp; '${twelve}'">x</a>`,
    ],
    [
      'a single-quoted attribute value holding a double quote',
      `<a title='${twelve}"${twelve}'>x</a>`,
    ],
    [
      'a quoted attribute value after spaces around the equals sign',
      `<a title =  "${spacedWords}">x</a>`,
    ],
    ['script text holding tags', `<script>${twelve}<b>${twelve}</script>`],
    [
      'script text past a script end tag inside an escaped script',
      `<script><!--<script></script>${twelve}--></script>`,
    ],
    [
      'script text past a comment that --!> closes',
      `<script><!--${twelve}--!>${spacedWords}</script>`,
    ],
    ['style text holding tags', `<style>${twelve}<b>${twelve}</style>`],
    [
      'style text past an end tag a letter keeps open',
      `<style>${twelve}</stylex ${spacedWords}</style>`,
    ],
    [
      'style text after an end tag inside a quoted attribute value',
      `<style a="</style>">${twelve}<b>${twelve}</style>`,
    ],
    [
      'title text joined by a reference',
      `<title>${twelve}&amp;${twelve}</title>`,
    ],
    ['CDATA text in an svg', `<svg><![CDATA[${twelve}<b>${twelve}]]></svg>`],
    [
      'an attribute value an svg style tokenizes as a tag',
      `<svg><style><a title="${spacedWords}">`,
    ],
    [
      'a comment after CDATA that HTML reads as a bogus comment',
      `<![CDATA[><!--${spacedWords}-->`,
    ],
    [
      'CDATA that HTML reads as an unclosed bogus comment',
      `<p><![CDATA[${spacedWords}`,
    ],
    ['a bogus comment after a question mark', `<?${spacedWords}>`],
    ['a bogus comment after an end tag of no name', `</1${spacedWords}>`],
    ['a run of whitespace', `<p>a${' '.repeat(20)}b</p>`],
    ['an attribute value holding NULs', `<a title="${nul.repeat(20)}">x</a>`],
    ['a comment of NULs', `<!--${nul.repeat(20)}-->`],
    ['text outside Latin-1', `<p>${'学'.repeat(20)}</p>`],
    [
      'an attribute value outside Latin-1',
      `<a title="${'学'.repeat(20)}">x</a>`,
    ],
    ['a comment outside Latin-1', `<!--${'学'.repeat(20)}-->`],
    ['emoji in text', `<p>${'🎉'.repeat(20)}</p>`],
    ['emoji in an attribute value', `<a title="${'🎉'.repeat(20)}">x</a>`],
    ['text mixing emoji and letters', `<p>${'a🎉'.repeat(20)}</p>`],
    ['Windows-1252 references in text', `<p>${windows1252References}</p>`],
    [
      'Windows-1252 references in an attribute value',
      `<a title="${windows1252References}">x</a>`,
    ],
    [
      'Windows-1252 references after twelve letters',
      `<p>${twelve}${windows1252References}</p>`,
    ],
    [
      'a code block indented with &nbsp;',
      `<pre><code>${'&nbsp;&nbsp;if&nbsp;(x&nbsp;&gt;&nbsp;0)&nbsp;{&nbsp;return&nbsp;y;&nbsp;}<br>'.repeat(20)}</code></pre>`,
    ],
    [
      'escaped markup in a code block',
      `<pre><code>${'&lt;li className=&quot;item&quot;&gt;&lt;/li&gt;'.repeat(20)}</code></pre>`,
    ],
    ['&nbsp; with a semicolon', '&nbsp;'.repeat(40)],
    ['&nbsp; without a semicolon', '&nbsp'.repeat(40)],
    ['an unknown named reference', `&${'z'.repeat(20)};`],
    ['Latin-1 named references in text', `<p>${latin1References}</p>`],
    [
      'Latin-1 named references without a semicolon in text',
      `<p>${legacyReferences}</p>`,
    ],
    [
      'Latin-1 named references in an attribute value',
      `<a title="${latin1References}">x</a>`,
    ],
    [
      'references without a semicolon before letters in an attribute value',
      `<a title="${'&ampx&nbspy&lt='.repeat(20)}">x</a>`,
    ],
    ...[
      'script',
      'style',
      'xmp',
      'iframe',
      'noembed',
      'noframes',
      'noscript',
      'textarea',
      'title',
    ].map((element): [string, string] => [
      `Latin-1 named references in ${element}`,
      `<${element}>${latin1References}</${element}>`,
    ]),
    [
      'Latin-1 named references in an upper-case script',
      `<SCRIPT>${latin1References}</SCRIPT>`,
    ],
    ['Latin-1 named references in plaintext', `<plaintext>${latin1References}`],
    ['Latin-1 named references in a comment', `<!--${latin1References}-->`],
    ['Latin-1 named references in a bogus comment', `<?${latin1References}>`],
    [
      'Latin-1 named references in svg CDATA holding a greater-than',
      `<svg><![CDATA[ > ${latin1References}]]></svg>`,
    ],
    [
      'Latin-1 named references in an escaped script past an inner end tag',
      `<script><!--<script></script>${latin1References}--></script>`,
    ],
    [
      'Latin-1 named references in a script past a double-escaped comment',
      `<script><!--<script></script>-->${latin1References}</script>`,
    ],
    [
      'Latin-1 named references in an attribute name after a value holding a greater-than',
      `<a title=">" b${latin1References}=1>x</a>`,
    ],
    ...['&#9 ', '&#32; ', '&#x20;\n', '&Tab; ', '&NewLine;\t'].map(
      (reference): [string, string] => [
        `${JSON.stringify(reference)} repeated between long text`,
        `<p>${'x'.repeat(40)}${reference.repeat(200)}${'y'.repeat(40)}</p>`,
      ]
    ),
  ])('charges at least what parse5 builds for %s', (_shape, html) => {
    const built = ropeHeapParse5Builds(html);
    expect(built).toBeGreaterThan(0);

    expect(pieceHeapCeiling(html)).toBeGreaterThanOrEqual(built);
  });

  it.each([
    ['a tag name that grows through less-than signs', `<${twelve}<${twelve}>`],
    ['a doctype identifier', `<!DOCTYPE html PUBLIC "${spacedWords}">`],
    ['a named reference in a tag name', `<a${'&nbsp;'.repeat(20)}>x</a>`],
  ])(
    'charges %s, which the tree counter reads as tag bytes, as a rope of every character',
    (_shape, html) => {
      expect(pieceHeapCeiling(html)).toBeGreaterThanOrEqual(
        (html.length - flatPieceLength) * HEAP_BYTES_PER_LONG_RUN_CHARACTER
      );
    }
  );

  it.each([
    ['a Latin-1 letter', 'a', HEAP_BYTES_PER_LONG_RUN_CHARACTER],
    [
      'a no-break space',
      String.fromCharCode(0xa0),
      HEAP_BYTES_PER_LONG_RUN_CHARACTER,
    ],
    ['a NUL', nul, HEAP_BYTES_PER_WIDE_PIECE_CHARACTER],
    ['a CJK character', '学', HEAP_BYTES_PER_WIDE_PIECE_CHARACTER],
    ['a surrogate pair', '🎉', HEAP_BYTES_PER_WIDE_PIECE_CHARACTER],
    [
      'a lone high surrogate',
      String.fromCharCode(0xd83c),
      HEAP_BYTES_PER_WIDE_PIECE_CHARACTER,
    ],
    [
      'a lone low surrogate',
      String.fromCharCode(0xdf89),
      HEAP_BYTES_PER_WIDE_PIECE_CHARACTER,
    ],
  ])('charges %s at its per-character rate', (_shape, character, rate) => {
    expect(pieceHeapCeiling(character.repeat(100))).toBe(100 * rate);
  });

  it.each([
    ['comment', '<!--'],
    ['double-quoted value', '<a b="'],
    ['script', '<script'],
    ['CDATA', '<![CDATA['],
    ['comment in a script', '<script><!--'],
    ['named reference', '&nbsp'],
    ['emoji', '🎉'],
  ])(
    'reads each character of a page of 50,000 unclosed %s openers once',
    (_shape, opener) => {
      const page = `${opener} x`.repeat(50_000);
      const counter: CharactersRead = { read: 0 };

      pieceHeapCeiling(countedString(page, counter));

      expect(counter.read).toBe(page.length);
    }
  );
});
