import type { Element } from 'domhandler';
import { firstDescendantTag } from './helpers/firstDescendantTag';

export const TOGGLE_TAGS: ReadonlySet<string> = new Set(['details']);

// Cherry-pick lists nested toggle lists too, and a list around another list
// starts with the same toggle, so both would become the same card. Keeps one
// list per toggle, preferring the one that carries a block id.
export function oneListPerToggle(
  lists: Element[],
  hasBlockId: (list: Element) => boolean
): Element[] {
  const kept = new Map<Element, Element>();
  for (const list of lists) {
    const toggle = firstDescendantTag(list, TOGGLE_TAGS) ?? list;
    const current = kept.get(toggle);
    if (current == null || (!hasBlockId(current) && hasBlockId(list))) {
      kept.set(toggle, list);
    }
  }
  return [...kept.values()];
}
