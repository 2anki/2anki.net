import {
  extractTemplateStyles,
  sanitizeCardHtml,
  sanitizeCss,
} from './sanitize';

describe('sanitizeCardHtml', () => {
  it('preserves mark tags with highlight-yellow_background class', () => {
    const html =
      '<p><mark class="highlight-yellow_background">yellow highlighted</mark></p>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('preserves hljs token spans on highlighted code', () => {
    const html =
      '<pre><code class="hljs language-javascript"><span class="hljs-keyword">const</span> x = 1;</code></pre>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('preserves mark tags with highlight-red_background class', () => {
    const html =
      '<p><mark class="highlight-red_background">red highlighted</mark></p>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('preserves mark tags with inline background style', () => {
    const input =
      '<p><mark style="background: rgb(251,243,219)">styled highlight</mark></p>';
    const result = sanitizeCardHtml(input);
    expect(result).toContain('<mark');
    expect(result).toContain('background');
    expect(result).toContain('styled highlight</mark>');
  });

  it('preserves multiple highlight colors in the same card', () => {
    const html =
      '<p><mark class="highlight-yellow_background">yellow</mark> and <mark class="highlight-blue_background">blue</mark></p>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('strips script tags', () => {
    expect(sanitizeCardHtml('<script>alert(1)</script>')).toBe('');
  });

  it('strips canvas tags used by the Image Occlusion template', () => {
    expect(
      sanitizeCardHtml('<canvas id="image-occlusion-canvas"></canvas>')
    ).toBe('');
  });

  it('strips on* event handlers from allowed elements', () => {
    const result = sanitizeCardHtml(
      '<rect x="0" y="0" onclick="alert(1)" onload="x()" />'
    );
    expect(result).not.toMatch(/\son[a-z]+=/i);
  });

  it('preserves static inline SVG occlusion primitives', () => {
    const svg =
      '<svg class="apkg-io-overlay" viewBox="0 0 1 1" preserveAspectRatio="none">' +
      '<image href="brain.png" x="0" y="0" width="1" height="1" preserveAspectRatio="none" />' +
      '<g><rect x="0.1" y="0.2" width="0.3" height="0.4" fill="#ffeba2" stroke="#e6a900" stroke-width="0.004" />' +
      '<ellipse cx="0.35" cy="0.35" rx="0.1" ry="0.05" fill="#ffeba2" />' +
      '<polygon points="0.1,0.2 0.3,0.4 0.5,0.1" fill="#ffeba2" /></g></svg>';
    const result = sanitizeCardHtml(svg);
    expect(result).toContain('<svg');
    expect(result).toContain('viewBox="0 0 1 1"');
    expect(result).toContain('<image');
    expect(result).toContain('href="brain.png"');
    expect(result).toContain('<rect');
    expect(result).toContain('<ellipse');
    expect(result).toContain('<polygon');
  });

  it('preserves basic formatting tags', () => {
    const html = '<p><strong>bold</strong> and <em>italic</em></p>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('preserves ruby furigana markup including rb and rp (regression: #3739)', () => {
    const html = '<ruby><rb>一</rb><rp>(</rp><rt>いち</rt><rp>)</rp></ruby>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('preserves details and summary toggle markup (regression: #3739)', () => {
    const html = '<details open><summary>hint</summary>answer</details>';
    expect(sanitizeCardHtml(html)).toBe(html);
  });
});

describe('sanitizeCss', () => {
  it('strips @import rules', () => {
    expect(sanitizeCss('@import url("evil.css");')).toBe('');
  });

  it('strips javascript: in expressions', () => {
    expect(sanitizeCss('expression(alert(1))')).toBe('alert(1))');
  });

  it('preserves highlight class definitions', () => {
    const css =
      '.highlight-yellow_background { background: rgb(251,243,219); }';
    expect(sanitizeCss(css)).toBe(css);
  });

  it.each([
    '.card { color: #222; & .front { font-family: "Noto Serif", serif; } }',
    '.card::before { content: "→ ✓ é 日本語 😀"; }',
    '@media (prefers-color-scheme: dark) { .night_mode .card { color: white; } }',
    'html { scroll-behavior: smooth; }',
  ])('keeps an ordinary card style %s', (css) => {
    expect(sanitizeCss(css)).toBe(css);
  });
});

describe('sanitizeCardHtml — print option', () => {
  const html = '<div id="popup"><button onclick="x()">Close</button>kept</div>';

  it('strips ids and keeps button labels by default', () => {
    expect(sanitizeCardHtml(html)).toBe('<div>Closekept</div>');
  });

  it('keeps ids and drops buttons with their labels when printing', () => {
    expect(sanitizeCardHtml(html, { print: true })).toBe(
      '<div id="popup">kept</div>'
    );
  });

  it('still drops scripts and event handlers when printing', () => {
    expect(
      sanitizeCardHtml('<div onclick="x()">a</div><script>x()</script>', {
        print: true,
      })
    ).toBe('<div>a</div>');
  });

  it('still drops scriptable styles and data links when printing', () => {
    expect(
      sanitizeCardHtml(
        '<div style="width: expression(mk)"><a href="data:text/plain,mk">a</a><img src="data:image/png;base64,iVBORw0KGgo=" /></div>',
        { print: true }
      )
    ).toBe(
      '<div><a>a</a><img src="data:image/png;base64,iVBORw0KGgo=" /></div>'
    );
  });

  it('removes the popup open-arrow glyph from anchors when printing', () => {
    expect(
      sanitizeCardHtml('<div id="popup"><a href="">↪</a>kept</div>', {
        print: true,
      })
    ).toBe('<div id="popup"><a></a>kept</div>');
  });

  it('removes the glyph wrapped in child tags inside the anchor when printing', () => {
    expect(
      sanitizeCardHtml('<a><span>↪</span></a><a><b>↪</b></a>', { print: true })
    ).toBe('<a><span></span></a><a><b></b></a>');
  });

  it('removes the glyph wrapped in a discarded tag inside the anchor when printing', () => {
    expect(sanitizeCardHtml('<a><foo>↪</foo></a>', { print: true })).toBe(
      '<a></a>'
    );
  });

  it('keeps a real link whose text is the arrow when printing', () => {
    const html = '<a href="https://x.com">↪</a>';
    expect(sanitizeCardHtml(html, { print: true })).toBe(html);
  });

  it('keeps the arrow as card text outside anchors when printing', () => {
    expect(sanitizeCardHtml('<a>↪</a><div>a ↪ b</div>', { print: true })).toBe(
      '<a></a><div>a ↪ b</div>'
    );
  });

  it('keeps anchors with an href when printing', () => {
    const html = '<a href="https://x.com">link</a><a href="#jump">frag</a>';
    expect(sanitizeCardHtml(html, { print: true })).toBe(html);
  });

  it('keeps href-less anchors that carry words when printing', () => {
    expect(
      sanitizeCardHtml('<a name="term">Key term</a> after', { print: true })
    ).toBe('<a>Key term</a> after');
  });

  it('keeps href-less anchors that wrap an image when printing', () => {
    const html = '<a><img src="logo.png" /></a>';
    expect(sanitizeCardHtml(html, { print: true })).toBe(html);
  });

  it('keeps a nested image beside the glyph when printing', () => {
    expect(
      sanitizeCardHtml('<a><span><img src="logo.png" /></span>↪</a>', {
        print: true,
      })
    ).toBe('<a><span><img src="logo.png" /></span></a>');
  });

  it('keeps symbol-only card text in href-less anchors when printing', () => {
    expect(
      sanitizeCardHtml('<a name="inf">∞</a> <a>→</a>', { print: true })
    ).toBe('<a>∞</a> <a>→</a>');
  });

  it('keeps href-less anchors on non-print surfaces', () => {
    expect(sanitizeCardHtml('<a>↪</a>kept')).toBe('<a>↪</a>kept');
  });
});

describe('extractTemplateStyles', () => {
  it('returns the contents of every <style> block in a template', () => {
    const template =
      '<div>{{Front}}</div><style>#a { color: red; }</style><style media="all">.b { top: 0; }</style>';
    expect(extractTemplateStyles(template)).toBe(
      '#a { color: red; }\n.b { top: 0; }'
    );
  });

  it('returns an empty string when the template has no <style>', () => {
    expect(extractTemplateStyles('{{Front}}')).toBe('');
  });
});

describe('sanitizeCss — cannot close its <style> element', () => {
  it.each([
    '.a{}</style><script>alert(1)</script>',
    '.a{}</sty</style>le><script>alert(1)</script>',
    '.a{}</style\n<img src=x onerror=alert(1)>',
  ])('leaves no HTML tag in %s', (css) => {
    const out = sanitizeCss(css);
    expect(out).not.toMatch(/<\/?[a-z]/i);
  });
});

describe('sanitizeCardHtml — URL schemes', () => {
  it.each([
    '<a href="data:text/plain,mk-link">open</a>',
    '<a href="DATA:text/plain,mk-link">open</a>',
    '<a href=" data:text/plain,mk-link">open</a>',
    '<a href="data:image/png;base64,bWstbGluaw==">open</a>',
  ])('drops a data URI from a link in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<a>open</a>');
  });

  it.each([
    ['<img src="data:text/plain,mk-img" alt="a" />', '<img alt="a" />'],
    [
      '<svg><image href="data:text/plain,mk-img"></image></svg>',
      '<svg><image></image></svg>',
    ],
  ])('drops a non-image data URI from an image source in %s', (html, kept) => {
    expect(sanitizeCardHtml(html)).toBe(kept);
  });

  it('drops a script URL from a link inside svg', () => {
    expect(
      sanitizeCardHtml('<svg><a href="javascript:void(0)">q</a></svg>')
    ).toBe('<svg><a>q</a></svg>');
  });

  it.each([
    '<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot" />',
    '<img src="https://example.com/brain.png" />',
    '<img src="paste-1.jpg" />',
    '<svg><image href="data:image/png;base64,iVBORw0KGgo="></image></svg>',
  ])('keeps the image source in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it.each([
    '<a href="https://example.com/page">web</a>',
    '<a href="mailto:hello@example.com">mail</a>',
    '<a href="/documentation">docs</a>',
  ])('keeps the link in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });
});

describe('sanitizeCardHtml — inline style', () => {
  it.each([
    '<div style="width: expression(mk)">a</div>',
    '<div style="background: url(javascript:void(0))">a</div>',
    '<div style="background: url(&quot;javascript:void(0)&quot;)">a</div>',
    String.raw`<div style="background: url(j\61vascript:void(0))">a</div>`,
    String.raw`<div style="background: url(java\script:void(0))">a</div>`,
    '<div style="width: expr/**/ession(mk)">a</div>',
    '<div style="-moz-binding: url(https://example.com/mk.xml)">a</div>',
  ])('drops a scriptable style in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
  });

  it.each([
    '<div style="color:red;font-weight:bold">a</div>',
    '<div style="background:url(https://example.com/bg.png)">a</div>',
    '<div style="scroll-behavior:smooth">a</div>',
    `<span style="font-family:'Fira Code', monospace">a</span>`,
  ])('keeps an ordinary style in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });
});

describe('sanitizeCardHtml — confusable and legacy scriptable styles', () => {
  it.each([
    '<div style="width: ｅｘｐｒｅｓｓｉｏｎ(mk)">a</div>',
    '<div style="width: expression（mk)">a</div>',
    '<div style="width: 𝐞𝐱𝐩𝐫𝐞𝐬𝐬𝐢𝐨𝐧(mk)">a</div>',
    '<div style="background: url(ｊａｖａｓｃｒｉｐｔ:void(0))">a</div>',
    '<div style="background: url(javascript：void(0))">a</div>',
    String.raw`<div style="background: url(\ff4a avascript:void(0))">a</div>`,
    '<div style="-ｍｏｚ-ｂｉｎｄｉｎｇ: url(https://example.com/mk.xml)">a</div>',
    '<div style="-MOZ-BINDING:url(https://example.com/mk.xml)">a</div>',
    String.raw`<div style="-moz-b\69nding: url(https://example.com/mk.xml)">a</div>`,
    '<div style="behavior: url(mk.htc)">a</div>',
    '<div style="BEHAVIOR:url(mk.htc)">a</div>',
    '<div style="color:red;behavior:url(mk.htc)">a</div>',
    '<div style="-ms-behavior: url(mk.htc)">a</div>',
    '<div style="width:ｅｘｐｒｅ／＊＊／ｓｓｉｏｎ(mk)">a</div>',
    '<div style="width:expre／＊＊／ssion(mk)">a</div>',
    String.raw`<div style="width:\22 ｅｘｐｒｅ／＊＊／ｓｓｉｏｎ(mk)">a</div>`,
    String.raw`<div style="width:\27 expre／＊＊／ssion(mk)">a</div>`,
    '<div style="width:＂expre／＊＊／ssion(mk)">a</div>',
    `<div style="content:'Ａ／＊Ｂ'">a</div>`,
    '<div style="width:express＼69on(mk)">a</div>',
    '<div style="width:ｅｘｐｒｅｓｓ＼６９ｏｎ(mk)">a</div>',
    '<div style="beh＼61vior:url(mk.htc)">a</div>',
    '<div style="background:url(java＼73 cript:void(0))">a</div>',
    '<div style="color:red; behavior :url(mk.htc)">a</div>',
    String.raw`<div style="beh\61vior: url(mk.htc)">a</div>`,
    String.raw`<div style="\62 ehavior: url(mk.htc)">a</div>`,
    '<div style="ｂｅｈａｖｉｏｒ: url(mk.htc)">a</div>',
    '<div style="-o-link: javascript:void(0)">a</div>',
    '<div style="@import url(javascript:void(0))">a</div>',
  ])('drops a scriptable style in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
  });

  it.each([
    '<div style="width:50%;color:#ff0000">a</div>',
    `<span style="font-family:'ＭＳ Ｐゴシック', 'Noto Sans CJK JP'">a</span>`,
    '<span style="font-family:微软雅黑, 맑은 고딕">a</span>',
    '<div style="scroll-behavior:smooth;overscroll-behavior:contain">a</div>',
    '<div style="font-size:１２px">a</div>',
    `<span style="font-family:'Helvetica Neue', Arial, sans-serif;font-size:1.2em;color:rgb(51, 51, 51)">a</span>`,
    '<span style="color:hsl(210 50% 40%);background-color:#fffbe6">a</span>',
    `<span style="content:'→ ✓ é 日本語 😀'">a</span>`,
  ])('keeps an ordinary style in %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });

  it('drops a style whose NFKC form outgrows the length cap', () => {
    const html = `<div style="content:'${'\uFDFA'.repeat(100_000)}'">a</div>`;
    expect(sanitizeCardHtml(html)).toBe('<div>a</div>');
  });
});

describe('sanitizeCardHtml — active content', () => {
  it('strips event handlers and keeps the element', () => {
    expect(
      sanitizeCardHtml(
        `<div onmouseover="this.setAttribute('data-x-test', 1)">a</div>`
      )
    ).toBe('<div>a</div>');
  });

  it.each([
    '<iframe src="https://example.com/mk"></iframe>',
    '<object data="https://example.com/mk"></object>',
    '<embed src="https://example.com/mk" />',
    '<svg><script>mk()</script></svg>',
    '<svg><foreignObject><div onclick="mk()">x</div></foreignObject></svg>',
  ])('leaves no active element from %s', (html) => {
    const out = sanitizeCardHtml(html);
    expect(out).not.toMatch(/<(?:iframe|object|embed|script|foreignobject)/i);
    expect(out).not.toMatch(/\son[a-z]+=/i);
  });

  it('keeps the text of MathML and drops its markup', () => {
    expect(sanitizeCardHtml('<math><mi>x</mi></math>')).toBe('x');
  });
});

describe('sanitizeCardHtml — study content renders unchanged', () => {
  it.each([
    '<span class="cloze">Paris</span> is the capital of France',
    '<span class="cloze" style="color:blue">[...]</span>',
    String.raw`<p>\(x^2 + y^2 = z^2\)</p>`,
    String.raw`<p>\[\int_0^1 f(x)\,dx\]</p>`,
    '<pre><code class="language-python">print(1 &lt; 2)</code></pre>',
    '<p><img src="paste-1.jpg" alt="diagram" /><br />caption</p>',
  ])('keeps %s', (html) => {
    expect(sanitizeCardHtml(html)).toBe(html);
  });
});
