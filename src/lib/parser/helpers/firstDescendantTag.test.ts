import * as cheerio from 'cheerio';

import type { Element } from 'domhandler';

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
  '<template><img src="t.png"><b>t</b></template><b>after</b>',
  '<b><template><strong>x</strong></template></b>',
  '<template><template><mark>x</mark></template></template><video></video>',
  '<svg><mark>m</mark><video></video></svg><b>after</b>',
  '<math><mi><mark>m</mark></mi></math>',
  '<noscript><b>n</b><img src="n.png"></noscript><mark>after</mark>',
  '<script><b>s</b></script><style>b{}</style><b>after</b>',
  'text <object data="a.pdf"></object>',
  '<span><embed src="a.swf"></span><iframe src="x"></iframe>',
  '<template><iframe src="x"></iframe></template><object></object>',
  '<svg><template><mark>m</mark><video></video></template></svg>',
  '<math><template><mark>m</mark></template></math><b>after</b>',
];

const SPECIAL_ELEMENTS = [
  {
    fragment: '<template><b>x</b></template>',
    tag: 'b',
    findSeesInside: false,
  },
  { fragment: '<svg><mark>x</mark></svg>', tag: 'mark', findSeesInside: true },
  { fragment: '<math><mi>x</mi></math>', tag: 'mi', findSeesInside: true },
  {
    fragment: '<noscript><b>x</b></noscript>',
    tag: 'b',
    findSeesInside: false,
  },
  { fragment: '<script><b>x</b></script>', tag: 'b', findSeesInside: false },
  { fragment: '<style><b>x</b></style>', tag: 'b', findSeesInside: false },
];

const SELECTORS = [
  { selector: 'strong,b,mark', names: new Set(['strong', 'b', 'mark']) },
  {
    selector: 'img, figure, audio, video',
    names: new Set(['img', 'figure', 'audio', 'video']),
  },
  {
    selector: 'img,svg,video,audio,object,embed,iframe',
    names: new Set([
      'img',
      'svg',
      'video',
      'audio',
      'object',
      'embed',
      'iframe',
    ]),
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
        expect(firstDescendantTag(root.get(0) as Element, names)).toBe(
          expected
        );
      }
    );
  });

  it.each(SPECIAL_ELEMENTS)(
    'sees inside $fragment exactly when find does ($findSeesInside)',
    ({ fragment, tag, findSeesInside }) => {
      const dom = cheerio.load(`<div id="root">${fragment}</div>`);
      const root = dom('#root');
      expect(root.find(tag).length > 0).toBe(findSeesInside);
      expect(
        firstDescendantTag(root.get(0) as Element, new Set([tag])) != null
      ).toBe(findSeesInside);
    }
  );

  it.each(FRAGMENTS)(
    'finds in %j from a detached copy what find found there',
    (fragment) => {
      const dom = cheerio.load(`<div id="root">${fragment}</div>`);
      const detached = dom('#root').clone();
      for (const { selector, names } of SELECTORS) {
        expect(firstDescendantTag(detached.get(0) as Element, names)).toBe(
          detached.find(selector).first().get(0) ?? null
        );
      }
    }
  );

  it.each(FRAGMENTS)(
    'finds from a template root holding %j what find found there',
    (fragment) => {
      const dom = cheerio.load(
        `<div><template id="root">${fragment}</template></div>`
      );
      const attached = dom('#root');
      const detached = attached.clone();
      for (const root of [attached, detached]) {
        for (const { selector, names } of SELECTORS) {
          expect(firstDescendantTag(root.get(0) as Element, names)).toBe(
            root.find(selector).first().get(0) ?? null
          );
        }
      }
    }
  );

  it.each(['svg', 'math'])(
    'finds from a template inside %s, which has no content fragment, what find found',
    (foreign) => {
      const dom = cheerio.load(
        `<div><${foreign}><template id="root"><mark>m</mark><video></video><b>b</b></template></${foreign}></div>`
      );
      const attached = dom('#root');
      for (const root of [attached, attached.clone()]) {
        for (const { selector, names } of SELECTORS) {
          expect(firstDescendantTag(root.get(0) as Element, names)).toBe(
            root.find(selector).first().get(0) ?? null
          );
        }
      }
    }
  );

  it('sees template content only from a root without an element parent, as find does', () => {
    const dom = cheerio.load(
      '<div id="root"><template><b>x</b></template></div>'
    );
    const attached = dom('#root');
    const detached = attached.clone();
    const bold = new Set(['b']);
    expect(attached.find('b').length).toBe(0);
    expect(firstDescendantTag(attached.get(0) as Element, bold)).toBeNull();
    expect(detached.find('b').length).toBe(1);
    expect(firstDescendantTag(detached.get(0) as Element, bold)).toBe(
      detached.find('b').get(0)
    );
  });

  const PAGES = [
    '<html><head><template><b>t</b><img src="t.png"></template><style>b{}</style></head><body><template><mark>m</mark></template><p>text <b>bold</b> <mark>m</mark> <img src="p.png"></p></body></html>',
    '<html><head><title>t</title></head><body><svg><mark>s</mark></svg><noscript><b>n</b></noscript><p>text <b>bold</b> <video></video></p></body></html>',
  ];

  it.each(
    PAGES.flatMap((html) =>
      ['html', 'head', 'body', 'p'].map((context) => ({ html, context }))
    )
  )(
    'matches find from the $context element of a whole page',
    ({ html, context }) => {
      const dom = cheerio.load(html);
      const root = dom(context);
      for (const { selector, names } of SELECTORS) {
        const expected = root.find(selector).first().get(0) ?? null;
        expect(firstDescendantTag(root.get(0) as Element, names)).toBe(
          expected
        );
      }
    }
  );

  it('never returns the root itself', () => {
    const dom = cheerio.load('<strong id="root">only</strong>');
    expect(
      firstDescendantTag(dom('#root').get(0) as Element, new Set(['strong']))
    ).toBeNull();
  });
});
