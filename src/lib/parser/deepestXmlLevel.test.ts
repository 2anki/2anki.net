import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import type { AnyNode } from 'domhandler';

import { deepestXmlLevel } from './deepestXmlLevel';

const INPUTS = 20_000;
const LONGEST_INPUT = 24;

const FRAGMENTS = [
  '<a>',
  '<a>',
  '<b>',
  '<A>',
  '<a/>',
  '<a / >',
  '<a/b>',
  '<script>',
  '</a>',
  '</b>',
  '</A>',
  '</ a>',
  '</a/>',
  '</a b="',
  '</>',
  '</script>',
  '<a b=">',
  "<a b='",
  '<a b=c/>',
  '<a =">',
  '<a b = "c"d>',
  '<a b=&',
  '<',
  '</',
  '<//',
  '<1',
  '<<b>',
  '>',
  '/',
  '/>',
  '"',
  "'",
  '=',
  ' ',
  '\n',
  '\t',
  '\f',
  '\r',
  '\v',
  '\0',
  '\u00a0',
  'x',
  '!',
  '?',
  ':',
  '[',
  ']',
  ']]>',
  '<!',
  '<!>',
  '<!->',
  '<!-',
  '<!--',
  '<!-->',
  '<!--->',
  '-',
  '--',
  '-->',
  '--!>',
  '<![CDATA[',
  '<![CDATA',
  '<![cdata[',
  '<![',
  '<!DOCTYPE a>',
  '<?',
  '<?>',
  '?>',
  '<?xml version="1.0"?>',
  '&',
  '&lt;',
  '&#60;',
  '&#x3',
];

function seededPicker(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % below;
  };
}

function randomInputs(seed: number, count: number): string[] {
  const pick = seededPicker(seed);
  return Array.from({ length: count }, () =>
    Array.from(
      { length: pick(LONGEST_INPUT) + 1 },
      () => FRAGMENTS[pick(FRAGMENTS.length)]
    ).join('')
  );
}

function deepestLevelCheerioBuilds(xml: string): number {
  const root = cheerio.load(xml, { xmlMode: true }).root()[0];
  let deepest = 0;
  const pending: { node: AnyNode; level: number }[] = [
    { node: root, level: 0 },
  ];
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

describe('deepestXmlLevel', () => {
  const samples = randomInputs(99, INPUTS).map((xml) => ({
    xml,
    built: deepestLevelCheerioBuilds(xml),
  }));

  it('reads the depth cheerio builds on every generated input', () => {
    const disagreements = samples.filter(
      ({ xml, built }) => deepestXmlLevel(xml, Infinity) !== built
    );

    expect(disagreements).toEqual([]);
  });

  it('is compared on inputs that nest and on inputs that do not', () => {
    const inputsAtLevel = (level: number) =>
      samples.filter(({ built }) => built === level).length;

    expect(
      [0, 1, 2, 3, 4].filter((level) => inputsAtLevel(level) < 100)
    ).toEqual([]);
  });

  it.each<[string, (xml: string) => string]>([
    ['<!> as a whole declaration', (xml) => xml.replaceAll('<!>', '')],
    ['<!-> as a whole declaration', (xml) => xml.replaceAll('<!->', '')],
    [
      '<!--> as an unfinished comment',
      (xml) => xml.replaceAll('<!-->', '<!--'),
    ],
    ['CDATA as a declaration', (xml) => xml.replaceAll('<![CDATA[', '<![')],
    ['names without their case', (xml) => xml.toLowerCase()],
    [
      'a slash as the end of a closing name',
      (xml) => xml.replaceAll('</a/>', '</a>'),
    ],
    ['self-closing tags as open', (xml) => xml.replaceAll('/>', '>')],
    ['quotes as plain characters', (xml) => xml.replaceAll('"', 'x')],
    ['instructions as text', (xml) => xml.replaceAll('<?', '')],
  ])('would show a counter that read %s', (_label, misread) => {
    const disagreements = samples.filter(
      ({ xml, built }) => deepestXmlLevel(misread(xml), Infinity) !== built
    );

    expect(disagreements.length).toBeGreaterThan(10);
  });

  it('counts no further than one level past the limit', () => {
    const overcounted = samples.filter(
      ({ xml, built }) => deepestXmlLevel(xml, 1) !== Math.min(built, 2)
    );

    expect(overcounted).toEqual([]);
  });
});
