import { markdownToHTML } from './markdown';

describe('markdownToHTML — scriptable inline styles', () => {
  it('renders raw HTML with a scriptable style as escaped text', () => {
    expect(markdownToHTML('<div style="width: expression(x)">b</div>')).toBe(
      '<p>&lt;div style=&quot;width: expression(x)&quot;&gt;b&lt;/div&gt;</p>\n'
    );
  });
});
