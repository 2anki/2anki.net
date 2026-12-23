import type { Element } from 'domhandler';
import { firstDescendantTag } from './helpers/firstDescendantTag';

export const TOGGLE_TAGS: ReadonlySet<string> = new Set(['details']);

export interface ListedToggle {
  list: Element;
  // Every listed element that shows this toggle, outermost first.
  candidates: Element[];
  toggle: Element;
}

function toggleShownBy(list: Element): Element {
  return TOGGLE_TAGS.has(list.name)
    ? list
    : (firstDescendantTag(list, TOGGLE_TAGS) ?? list);
}

// Cherry-pick lists nested toggle lists too, and a list around another list
// starts with the same toggle, as does a toggle with the class itself, so all
// of them would become the same card. Keeps the innermost list per toggle: its
// ancestors are where section tags are looked up.
export function oneListPerToggle(lists: Element[]): ListedToggle[] {
  const byToggle = new Map<Element, Element[]>();
  for (const list of lists) {
    const toggle = toggleShownBy(list);
    byToggle.set(toggle, [...(byToggle.get(toggle) ?? []), list]);
  }
  return [...byToggle].map(([toggle, candidates]) => ({
    list: candidates.filter((list) => list !== toggle).pop() ?? candidates[0],
    candidates,
    toggle,
  }));
}
