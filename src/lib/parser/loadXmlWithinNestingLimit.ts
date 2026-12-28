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
