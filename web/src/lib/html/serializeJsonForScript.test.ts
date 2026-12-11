// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { serializeJsonForScript } from './serializeJsonForScript';
import {
  LINE_SEPARATOR,
  PARAGRAPH_SEPARATOR,
  SCRIPT_BREAKOUT,
  parseStructuredDataScripts,
  scriptUnsafeCharactersIn,
} from '../../test/structuredDataScripts';

const HOSTILE_STRINGS = [
  '</script><script>alert(1)</script>',
  '<!-- <script>',
  ']]>',
  'Tom & Jerry > Tweety < Sylvester',
  `line${LINE_SEPARATOR}separator${PARAGRAPH_SEPARATOR}paragraph`,
  '</SCRIPT >',
  SCRIPT_BREAKOUT,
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
    expect(scriptUnsafeCharactersIn(serialized)).toEqual([]);
  });

  it('keeps the bytes of JSON.stringify when nothing needs escaping', () => {
    const value = { '@type': 'Question', name: 'How many cards?' };
    expect(serializeJsonForScript(value)).toBe(JSON.stringify(value));
  });

  it('keeps a closing script tag inert inside an inline script element', () => {
    const json = serializeJsonForScript({ text: SCRIPT_BREAKOUT });
    const parsed = parseStructuredDataScripts(
      `<!doctype html><html><head><script type="application/ld+json">${json}</script></head><body></body></html>`
    );
    expect(parsed).toEqual({
      structuredData: [{ text: SCRIPT_BREAKOUT }],
      otherScriptCount: 0,
      elementCount: 4,
    });
  });
});
