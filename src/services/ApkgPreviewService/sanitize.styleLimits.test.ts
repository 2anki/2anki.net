import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — style comment and size limits', () => {
  it('keeps the style before a 100 KB run of unterminated comment openers', () => {
    const style = 'color: red; ' + '/* '.repeat(34_000);

    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div style="color:red">a</div>'
    );
  });

  it('drops a style whose comment splits an expression', () => {
    expect(
      sanitizeCardHtml('<div style="width: expr/**/ession(mk)">a</div>')
    ).toBe('<div>a</div>');
  });

  it.each([
    '<div style="color: red /* note */">a</div>',
    '<div style="color: red; /* width: expression(mk)">a</div>',
  ])('keeps the style outside the comment in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<div style="color:red">a</div>');
  });

  it('keeps an ordinary style', () => {
    expect(
      sanitizeCardHtml('<span style="color: blue; font-weight: bold">a</span>')
    ).toBe('<span style="color:blue;font-weight:bold">a</span>');
  });

  it('keeps a 12 KB inline data-image background', () => {
    const image = 'A'.repeat(12_000);
    const html = `<div style="background-image:url(data:image/png;base64,${image})">a</div>`;

    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('drops a style attribute over 100 KB', () => {
    const style = 'color:red;' + ' '.repeat(102_400);

    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });
});
