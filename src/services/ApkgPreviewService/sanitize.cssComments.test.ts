import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — CSS comments in style attributes', () => {
  it.each([
    [
      '<span style="color: red /* note */">a</span>',
      '<span style="color:red">a</span>',
    ],
    [
      '<span style="/* Theme */ color: blue; font-weight: bold">a</span>',
      '<span style="color:blue;font-weight:bold">a</span>',
    ],
    [
      '<span style="color: red; /* width: expression(mk)">a</span>',
      '<span style="color:red">a</span>',
    ],
    [
      '<span style="font-size: 20px;/**/color: green">a</span>',
      '<span style="font-size:20px;color:green">a</span>',
    ],
    [
      '<span style="scroll-behavior: smooth /* keep */">a</span>',
      '<span style="scroll-behavior:smooth">a</span>',
    ],
  ])('keeps the harmless commented style in %s', (html, expected) => {
    expect(sanitizeCardHtml(html)).toBe(expected);
  });

  it.each([
    ['an expression split from its paren', 'width: expression/**/(x)'],
    ['an expression split mid-word', 'width: expr/**/ession(x)'],
    ['a javascript URL behind a comment', 'background: url(/**/javascript:x)'],
    ['a javascript scheme split', 'background: url(java/**/script:x)'],
    ['a binding split by a comment', '-moz/**/-binding: url(x)'],
    ['a binding after a comment', '/* a */-moz-binding: url(x)'],
    ['a behavior after a comment', 'color: red; /**/behavior: url(x.htc)'],
    ['a behavior split by a comment', 'beha/**/vior: url(x.htc)'],
    ['an import split by a comment', '@im/**/port url(x)'],
    ['an import after a comment', '/* a */@import url(x)'],
    [
      'an escaped expression after a comment',
      String.raw`/**/width: \65 xpression(x)`,
    ],
    ['an escaped behavior', String.raw`/**/\62 ehavior: url(x.htc)`],
    ['an escaped import', String.raw`/**/@\69mport url(x)`],
    ['an escaped comment opener', String.raw`x: \2f* a */; width: 1px`],
    [
      'a comment opener inside a string',
      `font-family: '/*'; width: expression(x)`,
    ],
    [
      'a comment closer inside a string',
      `a: 1/* '*/' */; width: expression(x)`,
    ],
  ])('drops the scriptable style hidden by %s', (_case, style) => {
    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });

  it.each([
    ['unterminated openers', '/*'.repeat(50_000)],
    ['openers and slashes', '/*/'.repeat(34_000)],
    ['open strings', `'/*`.repeat(34_000)],
    ['escapes and openers', '\\/*'.repeat(34_000)],
  ])('finishes a 100 KB run of %s quickly', (_case, run) => {
    const started = performance.now();
    sanitizeCardHtml(`<div style="color: red; ${run}">a</div>`);
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(1_000);
  });
});
