import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Note from './Note';
import Workspace from './WorkSpace';
import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';
import { detectMarkdownMCQ, detectNotionApiMCQ } from './findNotionToggleLists';
import extractListItems from './helpers/extractListItems';
import extractTextLines from './helpers/extractTextLines';
import handleClozeDeletions from './helpers/handleClozeDeletions';
import hasInlineClozeCode from './helpers/hasInlineClozeCode';
import { toSampleText } from './induction/toSampleText';
import { SLIDE_SOURCE_ATTRIBUTE, hasOnlySlideSource } from './slideSource';
import { SPLIT_HTML_ABOVE_BYTES } from './splitLargeHtml';

beforeEach(() => setupTests());

function toggle(front: string, back: string): string {
  return `<ul class="toggle"><li><details><summary>${front}</summary>${back}</details></li></ul>`;
}

function page(body: string): string {
  return `<!DOCTYPE html><html><head><title>Notes</title></head><body><article class="page sans"><header><h1 class="page-title">Notes</h1></header><div class="page-body">${body}</div></article></body></html>`;
}

function nestedDivs(levels: number): string {
  return `${'<div>'.repeat(levels)}innermost${'</div>'.repeat(levels)}`;
}

function nestedToggles(count: number): string {
  let nested = '<p>innermost</p>';
  for (let n = count; n > 0; n--) nested = toggle(`Question ${n}`, nested);
  return nested;
}

function nestedBareToggles(count: number): string {
  return `${'<details class="toggle"><summary>Question</summary>'.repeat(count)}<p>innermost</p>${'</details>'.repeat(count)}`;
}

function nestedLists(count: number): string {
  return `${'<ul><li>point'.repeat(count)}${'</li></ul>'.repeat(count)}`;
}

function parse(
  files: { name: string; contents: string }[],
  settings: Record<string, string> = {}
): DeckParser {
  return new DeckParser({
    name: files[0].name,
    settings: new CardOption({ cherry: 'false', ...settings }),
    files,
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function cardsOf(html: string) {
  return parse([{ name: 'notes.html', contents: html }]).payload[0].cards;
}

const LEVELS_AROUND_THE_BACK = tallyMarkupUpToLimit(
  page(toggle('Question', nestedDivs(0)))
).deepestLevel;

function pageOfLevels(levels: number): string {
  return page(
    toggle('Question', nestedDivs(levels - LEVELS_AROUND_THE_BACK + 1))
  );
}

describe('DeckParser on a page nested too deeply', () => {
  it('refuses a page one level over the limit', () => {
    const html = pageOfLevels(MAX_NESTING_LEVELS + 1);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it('converts a page exactly at the limit', () => {
    const html = pageOfLevels(MAX_NESTING_LEVELS);
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBe(MAX_NESTING_LEVELS);

    const cards = cardsOf(html);

    expect(cards).toHaveLength(1);
    expect(cards[0].back).toContain('innermost');
  });

  it('refuses a sub page nested too deeply', () => {
    const main = page(
      `${toggle('Question', 'Answer')}<figure class="link-to-page"><a href="Chapter%20one.html">Chapter one</a></figure>`
    );

    expect(() =>
      parse([
        { name: 'notes.html', contents: main },
        {
          name: 'Chapter one.html',
          contents: pageOfLevels(MAX_NESTING_LEVELS + 1),
        },
      ])
    ).toThrow(HtmlNestedTooDeeplyError);
  });

  it('refuses a deep toggle in a page large enough to split', () => {
    const prose = `<p>${'a plain sentence of prose. '.repeat(40)}</p>`;
    const filler = prose.repeat(Math.ceil(7_000_000 / prose.length));
    const html = page(
      `${filler}${toggle('Question', nestedDivs(MAX_NESTING_LEVELS))}${filler}`
    );
    expect(html.length).toBeGreaterThan(SPLIT_HTML_ABOVE_BYTES);

    expect(() => parse([{ name: 'notes.html', contents: html }])).toThrow(
      HtmlNestedTooDeeplyError
    );
  }, 60_000);

  it.each([
    [
      'the path clean-up opens a comment',
      '<!-- <path d="-\n->" ',
      {} as Record<string, string>,
    ],
    [
      'the no-underline setting opens a comment',
      '<!-- --border-bottom:0.05em solid>',
      { 'no-underline': 'true' },
    ],
  ])('reads the same string the parser reads when %s', (_name, start, set) => {
    const html = page(`${start}${'<div>'.repeat(5_000)}`);
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(
      MAX_NESTING_LEVELS
    );

    expect(() => parse([{ name: 'notes.html', contents: html }], set)).toThrow(
      HtmlNestedTooDeeplyError
    );
  });

  it('converts toggles nested 200 deep', () => {
    expect(cardsOf(page(nestedToggles(200)))[0].back).toContain('innermost');
  });

  it.each([
    ['', {}],
    [' with one toggle per card', { 'max-one-toggle-per-card': 'true' }],
  ] as [string, Record<string, string>][])(
    'refuses bare toggles that nest too deeply once they are wrapped%s',
    (_name, settings) => {
      const html = page(nestedBareToggles(900));
      expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(
        MAX_NESTING_LEVELS
      );

      expect(() =>
        parse([{ name: 'notes.html', contents: html }], settings)
      ).toThrow(HtmlNestedTooDeeplyError);
    }
  );

  it('converts bare toggles nested 240 deep', () => {
    expect(cardsOf(page(nestedBareToggles(240)))[0].back).toContain(
      'innermost'
    );
  });

  it('converts a list nested 200 deep', () => {
    const cards = cardsOf(page(toggle('Question', nestedLists(200))));

    expect(cards).toHaveLength(1);
    expect(cards[0].back.split('point')).toHaveLength(201);
  });

  it.each([
    ['list items', '<ul>', '<li>an item', '</ul>'],
    ['paragraphs', '', '<p>a paragraph', ''],
    ['table rows', '<table>', '<tr><td>a cell', '</table>'],
    ['line breaks', '', 'a line<br>', ''],
  ])('converts 5,000 unclosed %s side by side', (_name, open, item, close) => {
    const cards = cardsOf(
      page(toggle('Question', `${open}${item.repeat(5_000)}${close}`))
    );

    expect(cards).toHaveLength(1);
  });
});

const OPEN_DIVS = '<div>'.repeat(5_000);

const LEGACY_BACK_THAT_LOSES_A_QUOTE = `<ul><br t="<ul "></ul><i t="${OPEN_DIVS}">z</i>`;

const LEGACY_IMAGE_THAT_LOSES_A_QUOTE = `<ul><img t="<ul "></ul><i t="${OPEN_DIVS}">z</i>`;

const READS_DIFFERENTLY_ONCE_WRITTEN_OUT = `<form><math><mtext></form><form><mglyph><style></math>${OPEN_DIVS}</style></mglyph></form></mtext></math></form>`;

function build(html: string, settings: Record<string, string>) {
  const parser = parse([{ name: 'notes.html', contents: html }], settings);
  return parser.build(new Workspace(true, 'fs'));
}

describe('DeckParser on a card that nests too deeply only after a rewrite', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['its images are embedded', '<img src="a.png">', {}],
    ['the image is inside it', LEGACY_IMAGE_THAT_LOSES_A_QUOTE, {}],
    [
      'its audio is embedded',
      '<a href="a.mp3">sound</a>',
      { 'embed-images': 'false' },
    ],
    [
      'its bold is typed',
      '<strong>bold</strong>',
      { 'enable-input': 'true', cloze: 'false', tags: 'false' },
    ],
    ['its struck tags are read', '<del>tag</del>', { cloze: 'false' }],
    [
      'its code becomes the cloze',
      '<code>answer</code>',
      { 'cloze-from-toggle-content': 'true' },
    ],
    [
      'its list becomes overlapping clozes',
      '<ul><li>one</li><li>two</li></ul>',
      { 'overlapping-cloze': 'show-all' },
    ],
    ['its answer becomes plain text', 'answer', { paragraph: 'true' }],
    [
      'its slide source is read',
      `<p ${SLIDE_SOURCE_ATTRIBUTE}="">footer</p>`,
      { 'enable-input': 'true' },
    ],
  ] as [string, string, Record<string, string>][])(
    'refuses it when %s',
    async (_name, content, settings) => {
      const html = page(
        toggle(
          'A <strong>question</strong>',
          `${content}${LEGACY_BACK_THAT_LOSES_A_QUOTE}`
        )
      );
      expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(20);

      const converting = (async () =>
        build(html, { 'max-one-toggle-per-card': 'true', ...settings }))();

      await expect(converting).rejects.toThrow(HtmlNestedTooDeeplyError);
      expect(
        vi
          .mocked(console.info)
          .mock.calls.filter(([message]) =>
            String(message).includes('nested too deeply')
          )
      ).toHaveLength(1);
    }
  );

  it.each([
    [
      'a toggle heading is expanded',
      `<details><summary>Heading</summary>${toggle('Question', READS_DIFFERENTLY_ONCE_WRITTEN_OUT)}</details>`,
      {},
    ],
    [
      'a nested toggle is kept inside its parent',
      `<div style="display:contents">${toggle(
        'Question',
        `<div style="display:contents">${toggle('Nested', READS_DIFFERENTLY_ONCE_WRITTEN_OUT)}</div>`
      )}</div>`,
      { 'max-one-toggle-per-card': 'true' },
    ],
    [
      'a nested cloze title is unwrapped',
      toggle(
        'Question',
        toggle(`<code>${READS_DIFFERENTLY_ONCE_WRITTEN_OUT}</code>`, 'Answer')
      ),
      { 'promote-nested-cloze': 'true' },
    ],
  ] as [string, string, Record<string, string>][])(
    'refuses markup that reads differently once written out when %s',
    (_name, body, settings) => {
      const html = page(body);
      expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(40);

      expect(() =>
        parse([{ name: 'notes.html', contents: html }], settings)
      ).toThrow(HtmlNestedTooDeeplyError);
    }
  );

  it.each([
    ['hasInlineClozeCode', hasInlineClozeCode],
    ['handleClozeDeletions', handleClozeDeletions],
    ['extractListItems', extractListItems],
    ['extractTextLines', extractTextLines],
    ['hasOnlySlideSource', hasOnlySlideSource],
    ['toSampleText', toSampleText],
    ['detectMarkdownMCQ', detectMarkdownMCQ],
    ['detectNotionApiMCQ', detectNotionApiMCQ],
  ] as [string, (html: string) => unknown][])(
    '%s refuses a string nested too deeply',
    (_name, read) => {
      const html = `<code ${SLIDE_SOURCE_ATTRIBUTE}="">x</code>${OPEN_DIVS}`;

      expect(() => read(html)).toThrow(HtmlNestedTooDeeplyError);
    }
  );

  it('refuses bold or struck text nested too deeply', () => {
    const parser = parse([
      { name: 'notes.html', contents: page(toggle('Question', 'Answer')) },
    ]);

    expect(() => parser.treatBoldAsInput(OPEN_DIVS, false)).toThrow(
      HtmlNestedTooDeeplyError
    );
    expect(() =>
      parser.locateTags(new Note(`<del>tag</del>${OPEN_DIVS}`, ''), [])
    ).toThrow(HtmlNestedTooDeeplyError);
  });
});

describe('DeckParser on a card with ordinary nested toggles', () => {
  const nested = toggle(
    'First',
    `<p>one <strong>bold</strong></p>${toggle('Second', '<p>two <code>x</code></p><img src="https://example.com/a.svg">')}`
  );

  it('keeps them on the back with the legacy export', () => {
    expect(cardsOf(page(toggle('Question', nested)))[0].back).toBe(
      '<ul class="toggle"><li><details class="toggle"><summary class="toggle">First</summary><p>one <strong>bold</strong></p><ul class="toggle"><li><details class="toggle"><summary class="toggle">Second</summary><p>two <code>x</code></p><img src="https://example.com/a.svg"></details></li></ul></details></li></ul>'
    );
  });

  it('rewrites them the same way with one toggle per card', () => {
    const parser = parse(
      [
        {
          name: 'notes.html',
          contents: page(toggle('Question', `<p>zero</p>${nested}`)),
        },
      ],
      { 'max-one-toggle-per-card': 'true' }
    );

    expect(parser.payload[0].cards[0].back).toBe('<p>zero</p>');
  });

  it('keeps them on the back with the display:contents export', () => {
    const wrap = (html: string) =>
      `<div style="display:contents">${html}</div>`;
    const html = page(
      wrap(toggle('Question', wrap(toggle('First', '<p>one</p>'))))
    );
    const parser = parse([{ name: 'notes.html', contents: html }], {
      'max-one-toggle-per-card': 'true',
    });

    expect(parser.payload[0].cards[0].back.replace(/>\s+</g, '><')).toBe(
      '<details style="margin-left: 20px; margin-bottom: 10px;" class="toggle"><summary class="toggle">First</summary><p>one</p></details>'
    );
  });

  it('keeps the promoted toggles of an expanded heading', () => {
    const html = page(
      `<details><summary>Heading</summary>${toggle('One', '<p>1</p>')}${toggle('Two', '<p>2</p>')}</details>`
    );

    expect(cardsOf(html).map(({ name, back }) => [name, back])).toEqual([
      ["<div class='toggle'>One</div>", '<p>1</p>'],
      ["<div class='toggle'>Two</div>", '<p>2</p>'],
    ]);
  });
});
