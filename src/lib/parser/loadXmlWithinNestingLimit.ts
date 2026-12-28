import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import type { AnyNode } from 'domhandler';

import { deepestXmlLevel } from './deepestXmlLevel';
import {
  HtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';

function deepestElementLevel(root: AnyNode): number {
  let deepest = 0;
  let level = 0;
  let node: AnyNode | null = root;
  while (node != null) {
    if (isTag(node)) deepest = Math.max(deepest, level);
    if ('children' in node && node.children.length > 0) {
      node = node.children[0];
      level += 1;
      continue;
    }
    while (node != null && node !== root && node.nextSibling == null) {
      node = node.parent;
      level -= 1;
    }
    node = node == null || node === root ? null : node.nextSibling;
  }
  return deepest;
}

function tooDeepError(xml: string): HtmlNestedTooDeeplyError {
  console.info('[DeckParser] XML nested too deeply to convert, refused', {
    bytes: xml.length,
    thresholdLevels: MAX_NESTING_LEVELS,
  });
  return new HtmlNestedTooDeeplyError();
}

// The count refuses before a tree exists. The tree the caller gets has the
// final say, should a cheerio upgrade ever read a document differently.
export function loadXmlWithinNestingLimit(xml: string): cheerio.CheerioAPI {
  if (deepestXmlLevel(xml, MAX_NESTING_LEVELS) > MAX_NESTING_LEVELS) {
    throw tooDeepError(xml);
  }
  const $ = cheerio.load(xml, { xmlMode: true });
  if (deepestElementLevel($.root()[0]) > MAX_NESTING_LEVELS) {
    throw tooDeepError(xml);
  }
  return $;
}
