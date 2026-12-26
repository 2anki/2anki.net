import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — scriptable styles with no comment', () => {
  it.each([
    ['behavior', '<div style="behavior: url(x.htc)">a</div>'],
    ['@import', '<div style="color:red;@import url(x)">a</div>'],
  ])('drops a %s style that carries no comment', (_kind, html) => {
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
  });
});
