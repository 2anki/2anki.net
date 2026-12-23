import { tallyMarkupUpToLimit } from './htmlTooLargeToParse';
import { tallyTokenizerLongRuns } from './tokenizerLongRuns';

const twelve = 'aaaaaaaaaaaa';

describe('tallyTokenizerLongRuns', () => {
  it.each([
    [
      'text joined by a character reference',
      `<p>${twelve}&amp;${twelve}</p>`,
      25,
    ],
    [
      'text joined by a less-than that opens no tag',
      `<p>${twelve}<1${twelve}</p>`,
      26,
    ],
    ['text joined by an empty end tag', `<p>${twelve}</>${twelve}</p>`, 24],
    ['a comment holding tags and spaces', `<!--${twelve} <b> ${twelve}-->`, 29],
    [
      'a quoted attribute value holding references, quotes and spaces',
      `<a title="${twelve} &amp; '${twelve}'">x</a>`,
      29,
    ],
    [
      'a single-quoted attribute value holding a double quote',
      `<a title='${twelve}"${twelve}'>x</a>`,
      25,
    ],
    ['script text holding tags', `<script>${twelve}<b>${twelve}</script>`, 27],
    [
      'script text past a script end tag inside an escaped script',
      `<script><!--<script></script>${twelve}--></script>`,
      36,
    ],
    ['style text holding tags', `<style>${twelve}<b>${twelve}</style>`, 27],
    [
      'title text joined by a reference',
      `<title>${twelve}&amp;${twelve}</title>`,
      25,
    ],
  ])(
    'counts %s as one run, as parse5 builds it',
    (_shape, html, characters) => {
      expect(tallyTokenizerLongRuns(html)).toEqual({
        characters,
        wideCharacters: 0,
      });
      expect(tallyMarkupUpToLimit(html).longRunCharacters).toBe(characters);
    }
  );

  it.each([
    ['whitespace', `<p>${twelve} ${twelve}</p>`],
    ['a tag', `<p>${twelve}<b>${twelve}</b></p>`],
    ['a comment', `<p>${twelve}<!---->${twelve}</p>`],
    ['an attribute quote', `<a title="${twelve}" class="${twelve}">x</a>`],
    ['an upper-case script end tag', `<script>${twelve}</SCRIPT >${twelve}`],
  ])('ends a run at %s', (_boundary, html) => {
    expect(tallyTokenizerLongRuns(html).characters).toBe(0);
  });

  it('counts a tag name that grows through less-than signs', () => {
    const name = `${twelve}<${twelve}`;

    expect(tallyTokenizerLongRuns(`<${name}>`).characters).toBe(name.length);
  });

  it('counts CDATA text as one run', () => {
    const page = `<svg><![CDATA[${twelve}<b>${twelve}]]></svg>`;

    expect(tallyTokenizerLongRuns(page).characters).toBe(27);
  });

  it('counts characters outside Latin-1 again as wide', () => {
    expect(tallyTokenizerLongRuns('<p>学学学学学学学学学学学学学</p>')).toEqual(
      {
        characters: 13,
        wideCharacters: 13,
      }
    );
  });
});
