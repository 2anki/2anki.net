import type { Cheerio, CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export function splitMultiToggleLists(dom: CheerioAPI): void {
  const lists = dom('ul.toggle')
    .toArray()
    .filter((list) => dom(list).parents('details').length === 0);

  for (const list of lists) {
    splitToggleList(dom, list);
  }
}

function splitToggleList(dom: CheerioAPI, list: Element): void {
  const original = dom(list);
  const items = original.children('li').toArray();
  const groups: Element[][] = [];
  let group: Element[] = [];
  let foundToggle = false;

  for (const item of items) {
    if (dom(item).children('details').length > 0) {
      if (foundToggle) {
        groups.push(group);
        group = [];
      }
      foundToggle = true;
    }

    group.push(item);
  }

  if (groups.length === 0) {
    return;
  }

  groups.push(group);

  const attributes = Object.entries(original.attr() ?? {}).filter(
    ([name]) => name !== 'id'
  );
  let previous: Cheerio<AnyNode> = original;

  for (const itemsToMove of groups.slice(1)) {
    const sibling = dom('<ul></ul>');

    for (const [name, value] of attributes) {
      sibling.attr(name, value);
    }

    sibling.append(itemsToMove);
    previous.after(sibling);
    previous = sibling;
  }
}
