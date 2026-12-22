import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';

import { setupTests } from '../../test/configure-jest';
import { pairWordQuestionParagraphs } from '../../infrastracture/adapters/fileConversion/pairWordQuestionParagraphs';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const BARE_DETAILS =
  '<details open=""><summary>Parent one</summary><p>Parent body</p><details open=""><summary>Child open</summary><p>Child body</p></details><details><summary>Child closed</summary><p>Closed body</p></details></details>' +
  '<details><summary>Plain sibling</summary><p>Sibling body</p></details>';

const NOTION_PAGE_WITHOUT_TOGGLE_LIST = `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${BARE_DETAILS}</div></article></body></html>`;

const PLAIN_HTML = `<!DOCTYPE html><html><head><title>t</title></head><body>${BARE_DETAILS}</body></html>`;

const NOTION_2026_EXPORT = `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body"><details class="toggle" open=""><summary>Parent one</summary><div class="indented"><p>Parent body</p><details class="toggle" open=""><summary>Child open</summary><div class="indented"><p>Child body</p></div></details><details class="toggle"><summary>Child closed</summary><div class="indented"><p>Closed body</p></div></details></div></details><details class="toggle"><summary>Plain sibling</summary><div class="indented"><p>Sibling body</p></div></details></div></article></body></html>`;

const PAGES: [string, string][] = [
  [
    'a Notion page with no toggle list wrapper',
    NOTION_PAGE_WITHOUT_TOGGLE_LIST,
  ],
  ['plain HTML', PLAIN_HTML],
  ['a Notion export with bare toggle details', NOTION_2026_EXPORT],
];

function parse(html: string, settings: Record<string, string>): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings: new CardOption(settings),
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

function textOf(html: string): string {
  return cheerio.load(html).text().trim();
}

function faces(parser: DeckParser): [string, string][] {
  return parser.payload.flatMap((deck) =>
    deck.cards.map((card): [string, string] => [
      textOf(card.name),
      textOf(card.back),
    ])
  );
}

function summaryOf($: cheerio.CheerioAPI, details: Element): string {
  return $(details).children('summary').first().text().trim();
}

function nestedDetails(
  parser: DeckParser
): { summary: string; open: boolean }[] {
  return parser.payload.flatMap((deck) =>
    deck.cards.flatMap((card) =>
      [card.name, card.back].flatMap((side) => {
        const $ = cheerio.load(side);
        return $('details')
          .toArray()
          .map((details) => ({
            summary: summaryOf($, details),
            open: $(details).is('[open]'),
          }));
      })
    )
  );
}

describe('toggle mode on a page of bare details elements', () => {
  const MODES: [string, boolean][] = [
    ['open_toggle', true],
    ['close_toggle', false],
  ];
  const PAGES_WITHOUT_TOGGLE_CLASS = PAGES.slice(0, 2);
  const OPTIONS: [string, Record<string, string>, [string, string][]][] = [
    ['default settings', {}, PAGES],
    ['all toggles', { all: 'true' }, PAGES_WITHOUT_TOGGLE_CLASS],
  ];
  const CASES = OPTIONS.flatMap(([optionName, options, pages]) =>
    pages.flatMap(([label, html]) =>
      MODES.map(
        ([mode, open]) =>
          [mode, label, optionName, html, options, open] as const
      )
    )
  );

  it.each(CASES)(
    'applies %s to the nested toggles on %s with %s',
    (mode, _label, _optionName, html, options, open) => {
      const settings = { ...options, 'toggle-mode': mode };
      expect(nestedDetails(parse(html, settings))).toEqual([
        { summary: 'Child open', open },
        { summary: 'Child closed', open },
      ]);
    }
  );

  it.each(PAGES)(
    'makes a card from each top-level toggle on %s',
    (_label, html) => {
      const cards = faces(parse(html, { 'toggle-mode': 'open_toggle' }));
      expect(cards.map(([front]) => front)).toEqual([
        'Parent one',
        'Plain sibling',
      ]);
      expect(cards[1]).toEqual(['Plain sibling', 'Sibling body']);
    }
  );

  it('leaves the nested toggles as written for an unrecognised toggle-mode value', () => {
    expect(
      nestedDetails(
        parse(NOTION_PAGE_WITHOUT_TOGGLE_LIST, {
          'toggle-mode': 'not_a_toggle_mode',
        })
      )
    ).toEqual([
      { summary: 'Child open', open: true },
      { summary: 'Child closed', open: false },
    ]);
  });
});

describe('toggle mode on Word question pairs', () => {
  const PAIRS: [string, string][] = [
    ['Which bone forms the forehead?', 'The frontal bone'],
    ['Which muscle flexes the elbow?', 'The biceps brachii'],
    ['Which nerve supplies the diaphragm?', 'The phrenic nerve'],
  ];
  const QUESTION_THEN_ANSWER = PAIRS.flat()
    .map((line) => `<p>${line}</p>`)
    .join('');
  const WORD_PAGE = `<!DOCTYPE html><html><head><title>t</title></head><body>${pairWordQuestionParagraphs(QUESTION_THEN_ANSWER)}</body></html>`;

  it.each(['open_toggle', 'close_toggle'])(
    'pairs every question with its answer with %s',
    (mode) => {
      expect(faces(parse(WORD_PAGE, { 'toggle-mode': mode }))).toEqual(PAIRS);
    }
  );
});
