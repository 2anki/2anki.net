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

const CHERRY_EXPORT = page(
  toggle(
    `<details open=""><summary>Cherry parent 🍒</summary><p>Parent body</p>${toggle(
      `<details><summary>Cherry child 🍒</summary><p>Child body</p>${toggle(
        '<details open=""><summary>Cherry grandchild</summary><p>Grandchild body</p></details>'
      )}</details>`
    )}</details>`
  ) +
    toggle(
      '<details><summary>Plain sibling</summary><p>Sibling body</p></details>'
    )
);

const NESTED_EXPORTS = [LEGACY_EXPORT, DISPLAY_CONTENTS_EXPORT];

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

const OPTIONS: [string, Record<string, string>, string[]][] = [
  ['default settings', {}, NESTED_EXPORTS],
  [
    'promote-nested-toggles',
    { 'promote-nested-toggles': 'true' },
    NESTED_EXPORTS,
  ],
  ['promote-nested-cloze', { 'promote-nested-cloze': 'true' }, NESTED_EXPORTS],
  ['multiple choice', { 'mcq-enabled': 'true' }, NESTED_EXPORTS],
  [
    'one toggle per card',
    { 'max-one-toggle-per-card': 'true' },
    NESTED_EXPORTS,
  ],
  ['cherry-pick', { cherry: 'true' }, [CHERRY_EXPORT]],
  ['all toggles', { all: 'true' }, [...NESTED_EXPORTS, CHERRY_EXPORT]],
];

const MODES: [string, string, (source: boolean) => boolean][] = [
  ['open_toggle', 'open_toggle', () => true],
  ['close_toggle', 'close_toggle', () => false],
  [
    'an unrecognised toggle-mode value',
    'not_a_toggle_mode',
    (source) => source,
  ],
];

const CASES = MODES.flatMap(([modeName, mode, expectedOpen]) =>
  OPTIONS.map(
    ([optionName, options, pages]) =>
      [modeName, optionName, mode, options, pages, expectedOpen] as const
  )
);

function sourceOpen(source: Map<string, boolean>, summary: string): boolean {
  const open = source.get(summary);
  if (open === undefined) {
    throw new Error(`no toggle titled "${summary}" in the source page`);
  }
  return open;
}

describe('toggle mode on nested toggles in card output', () => {
  it.each(CASES)(
    'applies %s to every nested toggle with %s',
    (_modeName, _optionName, mode, options, pages, expectedOpen) => {
      const settings = { ...options, 'toggle-mode': mode };
      const found = pages.flatMap((html) => {
        const source = openBySummary(html);
        return detailsInCards(parse(html, settings)).map(
          ({ summary, open }) => ({
            summary,
            open,
            expected: expectedOpen(sourceOpen(source, summary)),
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
