import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

function page(body: string): string {
  return `<!DOCTYPE html><html><head><title>t</title></head><body><article class="page sans"><div class="page-body">${body}</div></article></body></html>`;
}

function toggle(details: string): string {
  return `<ul class="toggle"><li>${details}</li></ul>`;
}

const LEGACY_EXPORT = page(
  toggle(
    `<details open=""><summary>Parent one</summary><p>Parent body</p>${toggle(
      `<details open=""><summary>Child open</summary><p>Child body</p>${toggle(
        '<details><summary>Grandchild closed</summary><p>Grandchild body</p></details>'
      )}</details>`
    )}${toggle(
      `<details><summary>Child with <code>cloze</code> title</summary><p>Cloze body</p>${toggle(
        '<details open=""><summary>Grandchild open</summary><p>Deep body</p></details>'
      )}</details>`
    )}</details>`
  ) +
    toggle(
      '<details><summary>Which organelle makes energy?</summary><ul class="bulleted-list"><li><strong>Mitochondrion</strong></li><li>Ribosome</li><li>Nucleus</li></ul><p>It makes ATP.</p></details>'
    )
);

function contents(body: string): string {
  return `<div style="display:contents">${body}</div>`;
}

const DISPLAY_CONTENTS_EXPORT = page(
  contents(
    toggle(
      `<details open=""><summary>Parent two</summary>${contents('<p>Parent two body</p>')}${contents(
        toggle(
          `<details><summary>Nested plain</summary>${contents('<p>Nested body</p>')}</details>`
        )
      )}</details>`
    )
  )
);

function summaryOf($: cheerio.CheerioAPI, details: Element): string {
  return $(details).children('summary').first().text().trim();
}

function openBySummary(html: string): Map<string, boolean> {
  const $ = cheerio.load(html);
  return new Map(
    $('details')
      .toArray()
      .map((details) => [summaryOf($, details), $(details).is('[open]')])
  );
}

function detailsInCards(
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

function parse(html: string, settings: Record<string, string>): DeckParser {
  return new DeckParser({
    name: 'notes.html',
    settings: new CardOption(settings),
    files: [{ name: 'notes.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
}

const OPTIONS: [string, Record<string, string>][] = [
  ['default settings', {}],
  ['promote-nested-toggles', { 'promote-nested-toggles': 'true' }],
  ['promote-nested-cloze', { 'promote-nested-cloze': 'true' }],
  ['multiple choice', { 'mcq-enabled': 'true' }],
  ['one toggle per card', { 'max-one-toggle-per-card': 'true' }],
];

const MODES: [string, (source: boolean) => boolean][] = [
  ['open_toggle', () => true],
  ['close_toggle', () => false],
  ['keep_as_written', (source) => source],
];

const CASES = MODES.flatMap(([mode, expectedOpen]) =>
  OPTIONS.map(
    ([optionName, options]) =>
      [mode, optionName, options, expectedOpen] as const
  )
);

describe('toggle mode on nested toggles in card output', () => {
  it.each(CASES)(
    'applies %s to every nested toggle with %s',
    (mode, _optionName, options, expectedOpen) => {
      const settings = { ...options, 'toggle-mode': mode };
      const found = [LEGACY_EXPORT, DISPLAY_CONTENTS_EXPORT].flatMap((html) => {
        const source = openBySummary(html);
        return detailsInCards(parse(html, settings)).map(
          ({ summary, open }) => ({
            summary,
            open,
            expected: expectedOpen(source.get(summary) ?? false),
          })
        );
      });
      expect(found.length).toBeGreaterThan(0);
      expect(found.map(({ summary, open }) => ({ summary, open }))).toEqual(
        found.map(({ summary, expected }) => ({ summary, open: expected }))
      );
    }
  );
});
