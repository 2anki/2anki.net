import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — style comment and size limits', () => {
  it('drops a 100 KB run of unterminated comment openers', () => {
    const style = 'color: red; ' + '/* '.repeat(34_000);

    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });

  it.each([
    '<div style="width: expr/**/ession(mk)">a</div>',
    '<div style="color: red /* note */">a</div>',
    '<div style="color: red; /* width: expression(mk)">a</div>',
  ])('drops a style holding a comment, harmless or not, in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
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
