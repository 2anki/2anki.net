import type { ChildNode, Element } from 'domhandler';

export function isElementNode(node: ChildNode): node is Element {
  return node.type === 'tag' || node.type === 'script' || node.type === 'style';
}

function hasElementParent(root: Element): boolean {
  return root.parent != null && isElementNode(root.parent as ChildNode);
}

export function firstDescendantTag(
  root: Element,
  names: ReadonlySet<string>
): Element | null {
  const intoTemplateContent = !hasElementParent(root);
  const lists: ChildNode[][] = [root.children.filter(isElementNode)];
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
    const element = isElementNode(node);
    if (element && names.has(node.name)) {
      return node;
    }
    if (!('children' in node) || node.children.length === 0) {
      continue;
    }
    if (element || intoTemplateContent) {
      lists.push(node.children);
      positions.push(0);
    }
  }
  return null;
}
