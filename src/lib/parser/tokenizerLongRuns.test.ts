import { tallyMarkupUpToLimit } from './htmlTooLargeToParse';
import { tallyTokenizerLongRuns } from './tokenizerLongRuns';

const twelve = 'aaaaaaaaaaaa';
const spacedWords = 'a '.repeat(2_000);

function charactersParse5Builds(html: string): number {
  return tallyMarkupUpToLimit(html).longRunCharacters;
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
      25,
    ],
    [
      'a doctype identifier',
      `<!DOCTYPE html PUBLIC "${spacedWords}">`,
      spacedWords.length,
    ],
  ])(
    'charges %s, which the tree counter reads as tag bytes',
    (_shape, html, characters) => {
      expect(tallyTokenizerLongRuns(html).characters).toBeGreaterThanOrEqual(
        characters
      );
    }
  );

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
    expect(
      tallyTokenizerLongRuns(`<!--${'\u0000'.repeat(20)}-->`).wideCharacters
    ).toBe(20);
  });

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
