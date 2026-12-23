import type { CheerioAPI } from 'cheerio';
import type { AnyNode, Element, ParentNode } from 'domhandler';

export function splitMultiToggleLists(dom: CheerioAPI): void {
  const lists = dom('ul.toggle')
    .toArray()
    .filter((list) => dom(list).parents('details').length === 0);
  const listsAfter = new Map<AnyNode, Element[]>();
  const parentsToRelink = new Set<ParentNode>();

  for (const list of lists) {
    const newLists = splitToggleList(list);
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
}

function isElementNamed(node: AnyNode, name: string): node is Element {
  return 'name' in node && node.name === name;
}

function splitToggleList(list: Element): Element[] {
  const items = list.children.filter((child) => isElementNamed(child, 'li'));
  const groups: Element[][] = [];
  let group: Element[] = [];
  let foundToggle = false;

  for (const item of items) {
    if (item.children.some((child) => isElementNamed(child, 'details'))) {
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
