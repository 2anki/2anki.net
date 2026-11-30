import * as cheerio from 'cheerio';

import { firstDescendantTag } from './firstDescendantTag';

const FRAGMENTS = [
  '',
  'plain text only',
  '<strong>Osmosis</strong> is water crossing a membrane',
  'Water crossing a <b>membrane</b>',
  '<mark>highlighted</mark> then <strong>bold</strong>',
  '<em>aside</em> then <b>bold</b>',
  '<span><span><strong>deep</strong></span></span>',
  '<em><mark>inside</mark></em><strong>after</strong>',
  '<strong></strong><b>second</b>',
  '<a href="https://example.org"><strong>link</strong></a>',
  '<img src="a.png"> picture first',
  'text <img src="b.png"> then <figure><img src="c.png"></figure>',
  '<figure><figcaption>caption</figcaption></figure>',
  '<audio src="a.mp3"></audio>',
  '<video src="a.mp4"></video><img src="d.png">',
  '<span><span><span><video></video></span></span></span>',
  '<p>one</p><p>two <strong>three</strong></p>',
  '<ul><li>item <b>bold</b></li><li><mark>m</mark></li></ul>',
  '<table><tr><td><strong>cell</strong></td></tr></table>',
  '<details><summary>sum <img src="e.png"></summary>body</details>',
  '<!-- <strong>comment</strong> --> after',
  '<script>var strong = 1;</script><b>b</b>',
  '<svg><text>vector</text></svg><mark>m</mark>',
  '<strong><b>nested</b></strong>',
  '<b><strong>nested</strong></b>',
  '<i>i</i><u>u</u><code>c</code>',
  '<STRONG>upper</STRONG>',
  '<span class="strong">not a tag</span>',
  '<br><hr><b>after void</b>',
  '<mark></mark><img src="f.png">',
  '<strong>a</strong>'.repeat(5) + '<img src="g.png">',
  '<em>x</em>'.repeat(5) + '<figure></figure>',
  '<div><div><div><audio></audio><b>b</b></div></div></div>',
];

const SELECTORS = [
  { selector: 'strong,b,mark', names: new Set(['strong', 'b', 'mark']) },
  {
    selector: 'img, figure, audio, video',
    names: new Set(['img', 'figure', 'audio', 'video']),
  },
];

describe('firstDescendantTag', () => {
  it('covers at least 30 fragments', () => {
    expect(FRAGMENTS.length).toBeGreaterThanOrEqual(30);
  });

  describe.each(SELECTORS)('$selector', ({ selector, names }) => {
    it.each(FRAGMENTS)(
      'finds in %j the element find(...).first() found',
      (fragment) => {
        const dom = cheerio.load(`<div id="root">${fragment}</div>`);
        const root = dom('#root');
        const expected = root.find(selector).first().get(0) ?? null;
        expect(firstDescendantTag(root.get(0)!, names)).toBe(expected);
      }
    );
  });

  it('never returns the root itself', () => {
    const dom = cheerio.load('<strong id="root">only</strong>');
    expect(
      firstDescendantTag(dom('#root').get(0)!, new Set(['strong']))
    ).toBeNull();
  });

  it('finds the first of 80 000 children in linear time', () => {
    const runs = Array.from(
      { length: 40_000 },
      (_unused, index) => `<em>i${index}</em><span>s${index}</span>`
    ).join('');
    const dom = cheerio.load(`<p>${runs}<strong>last</strong></p>`);
    const found = firstDescendantTag(dom('p').get(0)!, new Set(['strong']));
    expect(dom(found!).text()).toBe('last');
  }, 2_000);
});
