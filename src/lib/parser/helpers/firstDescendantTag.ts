import type { ChildNode, Element, ParentNode } from 'domhandler';

function isElement(node: ChildNode): node is Element {
  return node.type === 'tag' || node.type === 'script' || node.type === 'style';
}

export function firstDescendantTag(
  root: ParentNode,
  names: ReadonlySet<string>
): Element | null {
  const pending: ChildNode[] = [...root.children].reverse();
  while (pending.length > 0) {
    const node = pending.pop() as ChildNode;
    if (isElement(node) && names.has(node.name)) {
      return node;
    }
    if ('children' in node) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        pending.push(node.children[index]);
      }
    }
  }
  return null;
}
