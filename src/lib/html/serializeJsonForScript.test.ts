import * as cheerio from 'cheerio';

import { serializeJsonForScript } from './serializeJsonForScript';

const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);

const SCRIPT_UNSAFE_CHARACTERS = [
  '<',
  '>',
  '&',
  LINE_SEPARATOR,
  PARAGRAPH_SEPARATOR,
];

const HOSTILE_STRINGS = [
  '</script><script>alert(1)</script>',
  '<!-- <script>',
  ']]>',
  'Tom & Jerry > Tweety < Sylvester',
  `line${LINE_SEPARATOR}separator${PARAGRAPH_SEPARATOR}paragraph`,
  '</SCRIPT >',
];

describe('serializeJsonForScript', () => {
  it.each([
    [{ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [] }],
    [{ nested: { list: [1, 2.5, null, true, 'text'] } }],
    [['a', { b: 'c' }]],
    ['plain string'],
    [42],
    [null],
    [{ hostile: HOSTILE_STRINGS }],
    [{ [HOSTILE_STRINGS[0]]: HOSTILE_STRINGS[1] }],
  ])('round-trips %j through JSON.parse unchanged', (value) => {
    expect(JSON.parse(serializeJsonForScript(value))).toEqual(value);
  });

  it.each(HOSTILE_STRINGS)('leaves no markup characters for %j', (text) => {
    const serialized = serializeJsonForScript({ name: text, list: [text] });
    expect(
      SCRIPT_UNSAFE_CHARACTERS.filter((character) =>
        serialized.includes(character)
      )
    ).toEqual([]);
  });

  it('keeps the bytes of JSON.stringify when nothing needs escaping', () => {
    const value = { content: 'Root', children: [] };
    expect(serializeJsonForScript(value)).toBe(JSON.stringify(value));
  });

  it('keeps a closing script tag inert inside an inline script element', () => {
    const breakout = '</script><script>globalThis.injected = true</script>';
    const html = `<!doctype html><html><head></head><body><script>var data = ${serializeJsonForScript({ text: breakout })};</script></body></html>`;
    const $ = cheerio.load(html);

    expect($('script')).toHaveLength(1);
    expect($('body *')).toHaveLength(1);
  });
});
