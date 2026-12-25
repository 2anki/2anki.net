import { sanitizeCardHtml, stripCssComments } from './sanitize';

describe('stripCssComments', () => {
  it('strips a 100 KB run of unterminated comment openers', () => {
    expect(stripCssComments('color: red; ' + '/* '.repeat(34_000))).toBe(
      'color: red; '
    );
  });

  it('treats an unterminated comment as running to the end', () => {
    expect(stripCssComments('color: red; /* width: expression(mk)')).toBe(
      'color: red; '
    );
  });

  it('strips closed comments and keeps the rest', () => {
    expect(stripCssComments('color: blue; /* a */font-weight: bold')).toBe(
      'color: blue; font-weight: bold'
    );
  });
});

describe('sanitizeCardHtml — style comment and size limits', () => {
  it('drops a scriptable style hidden by a closed comment', () => {
    expect(
      sanitizeCardHtml('<div style="width: expr/**/ession(mk)">a</div>')
    ).toBe('<div>a</div>');
  });

  it('keeps an ordinary style under the size limit', () => {
    expect(
      sanitizeCardHtml('<span style="color: blue; font-weight: bold">a</span>')
    ).toBe('<span style="color:blue;font-weight:bold">a</span>');
  });

  it('drops a style attribute over 10 KB', () => {
    const style = 'color: red;' + ' '.repeat(10_241);

    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });

  it('drops a 100 KB style of unterminated comment openers', () => {
    const style = 'color: red; ' + '/* '.repeat(34_000);

    expect(sanitizeCardHtml(`<div style="${style}">a</div>`)).toBe(
      '<div>a</div>'
    );
  });
});
