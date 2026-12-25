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
    [
      'a hex escape eating CR LF',
      'background:url(\\6a&#13;&#10;avascript:alert(1))',
    ],
    ['a raw CR LF after a hex escape', 'width:\\65\r\nxpression(x)'],
    ['an escaped backslash before LF', 'width:\\\\\nexpression(x)'],
    ['an escaped backslash before CR LF', 'width:\\\\\r\nexpression(x)'],
    ['an escaped backslash before FF', 'width:\\\\\fexpression(x)'],
    [
      'a tab escape inside javascript',
      'background:url(java\\9 script:alert(1))',
    ],
    ['a tab entity mid-scheme', "background:url('jav&#9;ascript:alert(1)')"],
    ['a tab escape mid-scheme', "background:url('jav\\9 ascript:alert(1)')"],
    ['an LF escape mid-scheme', "background:url('j\\a avascript:alert(1)')"],
    ['an LF entity mid-scheme', "background:url('javascr&#10;ipt:alert(1)')"],
    ['a tab entity in vbscript', "background:url('v&#9;bscript:x')"],
    ['a space before the expression paren', 'width:expression (x)'],
  ])('drops a scriptable style hidden by %s', (_case, style) => {
    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });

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
