import { sanitizeCardHtml } from './sanitize';

describe('sanitizeCardHtml — tables, code and highlights render unchanged', () => {
  it.each([
    '<table><tr><td style="background-color:rgb(255, 0, 0);text-align:center">a</td></tr></table>',
    '<pre><code class="hljs language-js"><span class="hljs-keyword">const</span></code></pre>',
    '<mark style="background-color:rgba(251,243,219,1)">h</mark>',
  ])('keeps %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });
});
