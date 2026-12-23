import {
  HEAP_BYTES_PER_LONG_RUN_CHARACTER,
  HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER,
  longRunHeapFloor,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';
import { LONG_RUN_LENGTH, tallyTokenizerLongRuns } from './tokenizerLongRuns';

const twelve = 'aaaaaaaaaaaa';
const spacedWords = 'a '.repeat(2_000);
const latin1References =
  '&nbsp;&lt;&gt;&amp;&quot;&apos;&LT;&GT;&AMP;&QUOT;'.repeat(20);
const legacyReferences = '&nbsp&lt&gt&amp&quot&LT&GT&AMP&QUOT&'.repeat(20);

function charactersParse5Builds(html: string): number {
  return tallyMarkupUpToLimit(html).longRunCharacters;
}

function ropeHeapParse5Builds(html: string): number {
  const tally = tallyMarkupUpToLimit(html);
  return (
    tally.longRunCharacters * HEAP_BYTES_PER_LONG_RUN_CHARACTER +
    tally.wideLongRunCharacters * HEAP_BYTES_PER_WIDE_LONG_RUN_CHARACTER
  );
}

const cellsPastTheFlatPiece = (characters: number) =>
  characters - (LONG_RUN_LENGTH - 1);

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
  });
  return counted as unknown as string;
}

describe('tallyTokenizerLongRuns', () => {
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
    ['style text holding tags', `<style>${twelve}<b>${twelve}</style>`],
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
    [
      'an attribute value holding NULs',
      `<a title="${'\u0000'.repeat(20)}">x</a>`,
    ],
    [
      'text holding characters outside Latin-1',
      '<p>学学学学学学学学学学学学学</p>',
    ],
    [
      'a code block indented with &nbsp;',
      `<pre><code>${'&nbsp;&nbsp;if&nbsp;(x&nbsp;&gt;&nbsp;0)&nbsp;{&nbsp;return&nbsp;y;&nbsp;}<br>'.repeat(20)}</code></pre>`,
    ],
    [
      'escaped markup in a code block',
      `<pre><code>${'&lt;li className=&quot;item&quot;&gt;&lt;/li&gt;'.repeat(20)}</code></pre>`,
    ],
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
  ])('charges at least what parse5 builds for %s', (_shape, html) => {
    const built = charactersParse5Builds(html);
    expect(built).toBeGreaterThan(0);

    expect(tallyTokenizerLongRuns(html).characters).toBeGreaterThanOrEqual(
      built
    );
  });

  it.each([
    [
      'a tag name that grows through less-than signs',
      `<${twelve}<${twelve}>`,
      cellsPastTheFlatPiece(25),
    ],
    [
      'a doctype identifier',
      `<!DOCTYPE html PUBLIC "${spacedWords}">`,
      cellsPastTheFlatPiece(spacedWords.length),
    ],
  ])(
    'charges %s, which the tree counter reads as tag bytes',
    (_shape, html, characters) => {
      expect(tallyTokenizerLongRuns(html).characters).toBeGreaterThanOrEqual(
        characters
      );
    }
  );

  it.each([
    ['with a semicolon', '&nbsp;'.repeat(40)],
    ['without a semicolon', '&nbsp'.repeat(40)],
  ])(
    'charges &nbsp; %s in text as the one narrow character it decodes to',
    (_shape, html) => {
      expect(tallyTokenizerLongRuns(html)).toEqual({
        characters: cellsPastTheFlatPiece(40),
        wideCharacters: 0,
      });
      expect(charactersParse5Builds(html)).toBe(cellsPastTheFlatPiece(40));
    }
  );

  it('charges a named reference in a tag name as the characters it is written in', () => {
    const html = `<a${'&nbsp;'.repeat(20)}>x</a>`;

    expect(tallyTokenizerLongRuns(html).characters).toBeGreaterThanOrEqual(
      cellsPastTheFlatPiece(1 + 6 * 20)
    );
  });

  it('charges an unknown named reference as the characters it is written in', () => {
    const html = `&${'z'.repeat(20)};`;

    expect(tallyTokenizerLongRuns(html).characters).toBe(
      charactersParse5Builds(html)
    );
  });

  it.each([
    ['an attribute value', `<a title="${'学'.repeat(20)}">x</a>`],
    ['a comment', `<!--${'学'.repeat(20)}-->`],
    ['text', `<p>${'学'.repeat(20)}</p>`],
  ])(
    'charges at least the wide characters parse5 builds in %s',
    (_shape, html) => {
      expect(
        tallyTokenizerLongRuns(html).wideCharacters
      ).toBeGreaterThanOrEqual(
        tallyMarkupUpToLimit(html).wideLongRunCharacters
      );
    }
  );

  it('charges a NUL as wide, since parse5 builds it as a replacement character', () => {
    const html = `<!--${'\u0000'.repeat(20)}-->`;
    const built = tallyMarkupUpToLimit(html).wideLongRunCharacters;
    expect(built).toBeGreaterThan(0);

    expect(tallyTokenizerLongRuns(html).wideCharacters).toBeGreaterThanOrEqual(
      built
    );
  });

  it.each([
    ['text', (references: string) => `<p>${references}</p>`],
    [
      'an attribute value',
      (references: string) => `<a title="${references}">x</a>`,
    ],
    [
      'text after twelve letters',
      (references: string) => `<p>${twelve}${references}</p>`,
    ],
  ])(
    'charges at least the heap parse5 builds for Windows-1252 references in %s',
    (_shape, wrap) => {
      const references = Array.from(
        { length: 32 },
        (_, n) => `&#x${(0x80 + n).toString(16)};`
      ).join('');
      const html = wrap(references);
      expect(tallyMarkupUpToLimit(html).wideLongRunCharacters).toBeGreaterThan(
        0
      );

      expect(longRunHeapFloor(html)).toBeGreaterThanOrEqual(
        ropeHeapParse5Builds(html)
      );
    }
  );

  it('charges a surrogate pair as one wide character', () => {
    expect(tallyTokenizerLongRuns('🎉'.repeat(20))).toEqual({
      characters: 14,
      wideCharacters: 14,
    });
  });

  it.each([
    ['text', `<p>${'🎉'.repeat(20)}</p>`],
    ['an attribute value', `<a title="${'🎉'.repeat(20)}">x</a>`],
    ['text mixing emoji and letters', `<p>${'a🎉'.repeat(20)}</p>`],
  ])(
    'charges at least the heap parse5 builds for emoji in %s',
    (_shape, html) => {
      expect(longRunHeapFloor(html)).toBeGreaterThanOrEqual(
        ropeHeapParse5Builds(html)
      );
    }
  );

  it.each([
    ['&#9 and a space', '&#9 '],
    ['&#32; and a space', '&#32; '],
    ['&#x20; and a line feed', '&#x20;\n'],
    ['&Tab; and a space', '&Tab; '],
    ['&NewLine; and a tab', '&NewLine;\t'],
  ])(
    'charges at least what parse5 builds for %s repeated between long text',
    (_shape, reference) => {
      const html = `<p>${'x'.repeat(40)}${reference.repeat(200)}${'y'.repeat(40)}</p>`;
      const built = charactersParse5Builds(html);
      expect(built).toBeGreaterThan(0);

      expect(tallyTokenizerLongRuns(html).characters).toBeGreaterThanOrEqual(
        built
      );
    }
  );

  it.each([
    ['whitespace', `${twelve} ${twelve}`],
    ['prose of short words', `<p>${'plain prose. '.repeat(1_000)}</p>`],
  ])(
    'ends a run at %s outside comments and quoted values',
    (_boundary, html) => {
      expect(tallyTokenizerLongRuns(html).characters).toBe(0);
    }
  );

  it.each([
    ['comment', '<!--'],
    ['bogus comment', '<!'],
    ['processing instruction', '<?'],
    ['double-quoted value', '<a b="'],
    ['single-quoted value', "<a b='"],
    ['spaced value', '<a b=    '],
    ['numeric reference', `&#x${'f'.repeat(20)}`],
    ['script', '<script'],
    ['CDATA', '<![CDATA['],
    ['comment in a script', '<script><!--'],
    ['named reference', '&nbsp'],
  ])(
    'reads a page of 50,000 unclosed %s openers in linear work',
    (_shape, opener) => {
      const page = `${opener} x`.repeat(50_000);
      const counter: CharactersRead = { read: 0 };

      tallyTokenizerLongRuns(countedString(page, counter));

      expect(counter.read).toBeGreaterThanOrEqual(page.length);
      expect(counter.read).toBeLessThan(page.length * 20);
    }
  );
});
