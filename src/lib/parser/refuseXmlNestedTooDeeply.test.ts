import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import type { AnyNode } from 'domhandler';
import {
  isHtmlNestedTooDeeplyError,
  MAX_NESTING_LEVELS,
} from './htmlTooLargeToParse';
import {
  deepestXmlLevel,
  refuseXmlNestedTooDeeply,
} from './refuseXmlNestedTooDeeply';

function cheerioDepth(xml: string): number {
  let deepest = 0;
  const pending: { node: AnyNode; level: number }[] = [
    { node: cheerio.load(xml, { xmlMode: true }).root()[0], level: 0 },
  ];
  for (let next = pending.pop(); next != null; next = pending.pop()) {
    if (isTag(next.node)) deepest = Math.max(deepest, next.level);
    if ('children' in next.node) {
      for (const child of next.node.children) {
        pending.push({ node: child, level: next.level + 1 });
      }
    }
  }
  return deepest;
}

const nested = (levels: number) =>
  `${'<a>'.repeat(levels)}x${'</a>'.repeat(levels)}`;

describe('deepestXmlLevel', () => {
  it.each([
    ['nothing', ''],
    ['plain text', 'just words'],
    ['siblings', '<r><a/><a></a><b>x</b></r>'],
    ['a declaration and a doctype', '<?xml version="1.0"?><!DOCTYPE r><r/>'],
    ['tags in a comment', '<r><!-- <a><b><c> --><d/></r>'],
    ['tags in CDATA', '<r><![CDATA[<a><b><c>]]><d/></r>'],
    ['tags in an attribute', '<r t="<a><b>"><c t=\'>\'/></r>'],
    ['a quote inside an unquoted value', '<r t=a"b><c/></r>'],
    ['a slash ending an unquoted value', '<r t=a/><c/></r>'],
    ['spaces around an attribute equals', '<r t = "a>b" ><c/></r>'],
    ['a bare attribute before the close', '<r t><c/></r>'],
    ['a self-closing tag with a space', '<r><a / ><b/></r>'],
    ['a loose less-than sign', '<r>1 < 2 <a/> <> </r>'],
    ['an end tag nothing opened', '<r><a></b><c/></a></r>'],
    ['an end tag closing several', '<r><a><b><c></a><d/></r>'],
    ['names that differ by case', '<A><a></A><b/></a>'],
    ['prefixed names', '<x:r><x:a><y:a/></x:a></x:r>'],
    ['an end tag with a space', '<r><a></a ><b/></r>'],
    ['an unterminated tag', '<r><a><b t="x'],
    ['an unterminated comment', '<r><!-- <a><b>'],
    ['void HTML names', '<r><br><img><hr></r>'],
    ['script content', '<r><script><a><b/></a></script></r>'],
    ['ten levels', nested(10)],
  ])('matches the depth cheerio builds for %s', (_label, xml) => {
    expect(deepestXmlLevel(xml)).toBe(cheerioDepth(xml));
  });
});

describe('refuseXmlNestedTooDeeply', () => {
  it('accepts a document exactly at the limit', () => {
    expect(refuseXmlNestedTooDeeply(nested(MAX_NESTING_LEVELS))).toBe(
      undefined
    );
  });

  it('accepts many siblings', () => {
    expect(refuseXmlNestedTooDeeply(`<r>${'<a/>'.repeat(50_000)}</r>`)).toBe(
      undefined
    );
  });

  it('refuses a document one level past the limit', () => {
    let failure: unknown;
    try {
      refuseXmlNestedTooDeeply(nested(MAX_NESTING_LEVELS + 1));
    } catch (error) {
      failure = error;
    }
    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });
});
