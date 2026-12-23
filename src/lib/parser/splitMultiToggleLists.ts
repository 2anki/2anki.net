import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element, ParentNode } from 'domhandler';
import { firstDescendantTag } from './helpers/firstDescendantTag';
import { TOGGLE_TAGS } from './oneListPerToggle';

type HoldsToggle = (item: Element) => boolean;

// Each list a split made, and the list it came out of. A section marker in the
// original applies to all of them.
export type SplitOrigins = WeakMap<Element, Element>;

export function splitMultiToggleLists(
  dom: CheerioAPI,
  origins: SplitOrigins = new WeakMap()
): void {
  const outermostLists = dom('ul.toggle')
    .toArray()
    .filter((list) => dom(list).parents('details').length === 0);
  splitLists(outermostLists, origins, (item) =>
    item.children.some((child) => isElementNamed(child, 'details'))
  );
}

// The first pass leaves the shapes that only show up once the toggles are
// listed: numbered lists, lists with no toggle class, and items that keep
// their toggle inside a div or another list. Returns whether it split any.
export function splitListedToggleLists(
  lists: Element[],
  origins: SplitOrigins
): boolean {
  return splitLists(
    lists.filter(
      (list) => isElementNamed(list, 'ul') || isElementNamed(list, 'ol')
    ),
    origins,
    (item) => firstDescendantTag(item, TOGGLE_TAGS) != null
  );
}

function splitLists(
  lists: Element[],
  origins: SplitOrigins,
  holdsToggle: HoldsToggle
): boolean {
  const listsAfter = new Map<AnyNode, Element[]>();
  const parentsToRelink = new Set<ParentNode>();

  for (const list of lists) {
    const newLists = splitToggleList(list, holdsToggle);
    if (newLists.length > 0 && list.parent != null) {
      listsAfter.set(list, newLists);
      parentsToRelink.add(list.parent);
      const origin = origins.get(list) ?? list;
      newLists.forEach((newList) => origins.set(newList, origin));
    }
  }

  for (const parent of parentsToRelink) {
    setChildren(
      parent,
      parent.children.flatMap((child) => [
        child,
        ...(listsAfter.get(child) ?? []),
      ])
    );
  }

  return parentsToRelink.size > 0;
}

function isElementNamed(node: AnyNode, name: string): node is Element {
  return 'name' in node && node.name === name;
}

function splitToggleList(list: Element, holdsToggle: HoldsToggle): Element[] {
  const items = list.children.filter((child) => isElementNamed(child, 'li'));
  const groups: Element[][] = [];
  let group: Element[] = [];
  let foundToggle = false;

  for (const item of items) {
    if (holdsToggle(item)) {
      if (foundToggle) {
        groups.push(group);
        group = [];
      }
      foundToggle = true;
    }

    group.push(item);
  }

  if (groups.length === 0) {
    return [];
  }

  groups.push(group);

  const movedItems = new Set<AnyNode>(groups.slice(1).flat());
  setChildren(
    list,
    list.children.filter((child) => !movedItems.has(child))
  );

  let itemsBefore = groups[0].length;
  return groups.slice(1).map((itemsToMove) => {
    const newList = list.cloneNode(false);
    if (list.name === 'ol' && list.attribs.reversed == null) {
      // A split list inside an answer is still shown there, so it keeps counting.
      const start = listStart(list);
      newList.attribs.start = String(start + itemsBefore);
    }
    itemsBefore += itemsToMove.length;
    // Keeping the id would let the seenIds dedup in DeckParser drop the new cards.
    delete newList.attribs.id;
    setChildren(newList, itemsToMove);
    return newList;
  });
}

function listStart(list: Element): number {
  const start = Number.parseInt(list.attribs.start ?? '1', 10);
  return Number.isNaN(start) ? 1 : start;
}

function setChildren(parent: ParentNode, children: AnyNode[]): void {
  parent.children = children;
  children.forEach((child, index) => {
    child.parent = parent;
    child.prev = children[index - 1] ?? null;
    child.next = children[index + 1] ?? null;
  });
}
