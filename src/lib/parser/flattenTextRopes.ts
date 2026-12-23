import type { AnyNode } from 'domhandler';
import { hasChildren, isText } from 'domhandler';

const ANY_CHARACTER = /[^]/;

// parse5 appends to a text node one token at a time, so V8 holds its data as
// a rope of one cell per token, about 16 bytes per character. A regex match
// flattens its subject, and the next collection frees the cells.
export function flattenTextRopes(root: AnyNode): void {
  const pending: AnyNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (isText(node)) {
      ANY_CHARACTER.test(node.data);
    } else if (hasChildren(node)) {
      for (const child of node.children) pending.push(child);
    }
  }
}
