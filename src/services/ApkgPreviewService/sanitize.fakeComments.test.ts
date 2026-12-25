import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — comment openers that are not comments', () => {
  it.each([
    String.raw`<div style='font-family:"/*";width:expression(x)'>a</div>`,
    String.raw`<div style="x:\2f*;width:expression(x)">a</div>`,
    String.raw`<div style='x:"/*";width:expr/**/ession(x)'>a</div>`,
    String.raw`<div style='x:"/*";width:expr/*junk*/ession(x)'>a</div>`,
    String.raw`<div style="x:\2f*;width:expr/**/ession(x)">a</div>`,
    String.raw`<div style='font-family:"/*";background:url(java/**/script:x)'>a</div>`,
  ])('drops the scriptable style in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
  });

  it.each(['\n', '\r\n', '\f'])(
    'drops a javascript URL split by an escaped line break (%j)',
    (lineBreak) => {
      expect(
        sanitizeCardHtml(
          `<div style='background:url("java\\${lineBreak}script:alert(1)")'>a</div>`
        )
      ).toBe('<div>a</div>');
    }
  );

  it.each([
    ['<span style="color:red">a</span>', '<span style="color:red">a</span>'],
    [
      '<span style="font-weight:bold">a</span>',
      '<span style="font-weight:bold">a</span>',
    ],
    [
      `<span style='font-family:"Arial"'>a</span>`,
      '<span style="font-family:&quot;Arial&quot;">a</span>',
    ],
  ])('keeps the legitimate style in %s', (html, expected) => {
    expect(sanitizeCardHtml(html)).toBe(expected);
  });
});
