import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import type { AnyNode } from 'domhandler';

import {
  MAX_FRAGMENT_TAG_WORK,
  MAX_NESTING_LEVELS,
  refuseHtmlFragmentTooLargeToParse,
  refuseHtmlTooLargeToParse,
  refuseNestedTooDeeply,
  tallyFragmentUpToLimit,
} from './htmlTooLargeToParse';

// A start tag puts at most three elements on the way down to any one node (a
// cell typed straight into a table brings its body and row with it), and a
// formatting element parse5 reopens or clones replaces the one it closed. The
// rest are the ones a parse can add once: the document wrappers and the
// paragraph or line break an unmatched end tag makes.
const LEVELS_A_TAG_CAN_ADD = 3;
const LEVELS_ADDED_ONCE = 8;

function startsWithLetter(code: number): boolean {
  const lowerCased = code | 32;
  return lowerCased >= 97 && lowerCased <= 122;
}

// Counts what could be a start tag, wherever it sits, so it needs no parse and
// lets an ordinary card through without one.
export function cannotNestDeeperThan(html: string, levels: number): boolean {
  let tagsLeft = Math.floor(
    (levels - LEVELS_ADDED_ONCE) / LEVELS_A_TAG_CAN_ADD
  );
  let at = html.indexOf('<');
  while (at !== -1 && tagsLeft >= 0) {
    if (startsWithLetter(html.charCodeAt(at + 1))) tagsLeft--;
    at = html.indexOf('<', at + 1);
  }
  return tagsLeft >= 0;
}

// Each '<' starts at most one top-level node and the text after it. Half the
// fragment limit covers moving that many; the other half is left for the tags
// cannotNestDeeperThan lets through.
const MOST_MARKUP_OPENERS_UNTALLIED = Math.floor(
  (Math.floor(Math.sqrt(MAX_FRAGMENT_TAG_WORK)) - 1) / 2
);

function cannotOutworkTheFragmentLimit(html: string): boolean {
  let openersLeft = MOST_MARKUP_OPENERS_UNTALLIED;
  let at = html.indexOf('<');
  while (at !== -1 && openersLeft >= 0) {
    openersLeft--;
    at = html.indexOf('<', at + 1);
  }
  return openersLeft >= 0;
}

function canSkipTheFragmentTally(html: string, levels: number): boolean {
  return (
    cannotNestDeeperThan(html, levels) && cannotOutworkTheFragmentLimit(html)
  );
}

// loadDOM checks the page, but a card is cut out of it, written out and
// rewritten as text, so what cheerio reads back can nest differently.
export function loadCardDocument(html: string): cheerio.CheerioAPI {
  if (!cannotNestDeeperThan(html, MAX_NESTING_LEVELS)) {
    refuseHtmlTooLargeToParse(html);
  }
  return cheerio.load(html);
}

// The same string can nest differently as a fragment than as a document.
export function loadCardFragment(html: string): cheerio.CheerioAPI {
  if (!canSkipTheFragmentTally(html, MAX_NESTING_LEVELS)) {
    refuseHtmlFragmentTooLargeToParse(html);
  }
  return cheerio.load(html, null, false);
}

function levelsAbove(node: AnyNode): number {
  let levels = 0;
  for (let above = node.parent; above != null; above = above.parent) levels++;
  return levels;
}

function levelsWithin(root: AnyNode): number {
  let deepest = 0;
  const pending = [{ node: root, level: 1 }];
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    const { node, level } = next;
    deepest = Math.max(deepest, level);
    if ('children' in node) {
      for (const child of node.children) {
        pending.push({ node: child, level: level + 1 });
      }
    }
  }
  return deepest;
}

function isFlattenedWrapper(node: AnyNode): boolean {
  return (
    isTag(node) && node.attribs.style?.includes('display:contents') === true
  );
}

// DeckParser wraps and rewrites the page after reading it, so the tree can end
// up deeper than the string that was checked. Wrappers it takes out again
// before writing a card do not count.
export function refusePageNestedTooDeeply(
  dom: cheerio.CheerioAPI,
  html: string
): void {
  const pending: { node: AnyNode; levelsAbove: number }[] = [
    { node: dom.root()[0], levelsAbove: 0 },
  ];
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    const { node } = next;
    const counts = isTag(node) && !isFlattenedWrapper(node);
    const level = next.levelsAbove + (counts ? 1 : 0);
    if (level > MAX_NESTING_LEVELS) refuseNestedTooDeeply(html);
    if ('children' in node) {
      for (const child of node.children) {
        pending.push({ node: child, levelsAbove: level });
      }
    }
  }
}

// Markup put back into the page may take it past the limit only as far as the
// markup it replaces already did. cheerio replaces nothing, and reads nothing,
// for a target already taken out of its tree.
export function replaceWithCardHtml<T extends AnyNode>(
  target: cheerio.Cheerio<T>,
  html: string
): void {
  const replaced = target.get(0);
  if (replaced?.parent == null) return;
  const room = MAX_NESTING_LEVELS - levelsAbove(replaced);
  if (!canSkipTheFragmentTally(html, room)) {
    refuseHtmlFragmentTooLargeToParse(html);
    const levels = tallyFragmentUpToLimit(html).deepestLevel - 1;
    if (levels > Math.max(room, levelsWithin(replaced))) {
      refuseNestedTooDeeply(html);
    }
  }
  target.replaceWith(html);
}
