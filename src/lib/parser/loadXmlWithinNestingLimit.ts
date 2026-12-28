import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import type { AnyNode } from 'domhandler';

import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';

function deepestElementLevel(root: AnyNode): number {
  let deepest = 0;
  const pending = [{ node: root, level: 0 }];
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    const { node, level } = next;
    if (isTag(node)) deepest = Math.max(deepest, level);
    if ('children' in node) {
      for (const child of node.children) {
        pending.push({ node: child, level: level + 1 });
      }
    }
  }
  return deepest;
}

// Reads the depth off the tree the caller gets, so the two cannot disagree.
// Loading does not recurse; cheerio's selectors and the callers' own walks do.
export function loadXmlWithinNestingLimit(xml: string): cheerio.CheerioAPI {
  const $ = cheerio.load(xml, { xmlMode: true });
  if (deepestElementLevel($.root()[0]) <= MAX_NESTING_LEVELS) return $;
  console.info('[DeckParser] XML nested too deeply to convert, refused', {
    bytes: xml.length,
    thresholdLevels: MAX_NESTING_LEVELS,
  });
  throw new HtmlNestedTooDeeplyError();
}
