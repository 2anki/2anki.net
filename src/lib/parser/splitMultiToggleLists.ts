import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element, ParentNode } from 'domhandler';
import { firstDescendantTag } from './helpers/firstDescendantTag';
import { TOGGLE_TAGS } from './oneListPerToggle';

type HoldsToggle = (item: Element) => boolean;

export function splitMultiToggleLists(dom: CheerioAPI): void {
  const outermostLists = dom('ul.toggle')
    .toArray()
    .filter((list) => dom(list).parents('details').length === 0);
  splitLists(outermostLists, (item) =>
    item.children.some((child) => isElementNamed(child, 'details'))
  );
}

// The first pass leaves the shapes that only show up once the toggles are
// listed: numbered lists, lists with no toggle class, and items that keep
// their toggle inside a div or another list. Returns whether it split any.
export function splitListedToggleLists(lists: Element[]): boolean {
  return splitLists(
    lists.filter(
      (list) => isElementNamed(list, 'ul') || isElementNamed(list, 'ol')
    ),
    (item) => firstDescendantTag(item, TOGGLE_TAGS) != null
  );
}

function splitLists(lists: Element[], holdsToggle: HoldsToggle): boolean {
  const listsAfter = new Map<AnyNode, Element[]>();
  const parentsToRelink = new Set<ParentNode>();

  for (const list of lists) {
    const newLists = splitToggleList(list, holdsToggle);
    if (newLists.length > 0 && list.parent != null) {
      listsAfter.set(list, newLists);
      parentsToRelink.add(list.parent);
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

  return groups.slice(1).map((itemsToMove) => {
    const newList = list.cloneNode(false);
    // Keeping the id would let the seenIds dedup in DeckParser drop the new cards.
    delete newList.attribs.id;
    setChildren(newList, itemsToMove);
    return newList;
  });
}

function setChildren(parent: ParentNode, children: AnyNode[]): void {
  parent.children = children;
  children.forEach((child, index) => {
    child.parent = parent;
    child.prev = children[index - 1] ?? null;
    child.next = children[index + 1] ?? null;
  });
}
