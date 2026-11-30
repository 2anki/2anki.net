import type { CheerioAPI } from 'cheerio';
import type { ChildNode, Element } from 'domhandler';

export function isElementNode(node: ChildNode): node is Element {
  return node.type === 'tag' || node.type === 'script' || node.type === 'style';
}

const TEMPLATE_MET = Symbol('template');

function walkForFirst(
  root: Element,
  names: ReadonlySet<string>
): Element | null | typeof TEMPLATE_MET {
  const lists: ChildNode[][] = [root.children];
  const positions: number[] = [0];
  while (lists.length > 0) {
    const depth = lists.length - 1;
    const list = lists[depth];
    const position = positions[depth];
    if (position >= list.length) {
      lists.pop();
      positions.pop();
      continue;
    }
    positions[depth] = position + 1;
    const node = list[position];
    if (!isElementNode(node)) {
      continue;
    }
    if (names.has(node.name)) {
      return node;
    }
    if (node.name === 'template') {
      return TEMPLATE_MET;
    }
    if (node.children.length > 0) {
      lists.push(node.children);
      positions.push(0);
    }
  }
  return null;
}

export function firstDescendantTag(
  dom: CheerioAPI,
  root: Element,
  names: ReadonlySet<string>
): Element | null {
  const found = walkForFirst(root, names);
  if (found !== TEMPLATE_MET) {
    return found;
  }
  return (
    dom(root)
      .find([...names].join(','))
      .first()
      .get(0) ?? null
  );
}
