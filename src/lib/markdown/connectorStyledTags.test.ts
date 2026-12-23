import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import { markdownToHTML, markdownToInlineHTML } from '../markdown';
import { serializeCardsToMarkdown } from '../../services/mcp/serializeCardsToMarkdown';
import { markConnectorStyledTags } from './connectorStyledTags';

const connectorBlock = (input: string) =>
  markdownToHTML(markConnectorStyledTags(input));
const connectorInline = (input: string) =>
  markdownToInlineHTML(markConnectorStyledTags(input));

const elementNames = (html: string): string[] =>
  cheerio
    .load(
      html,
      null,
      false
    )('*')
    .toArray()
    .filter(isTag)
    .map((element) => element.tagName.toLowerCase());

const visibleText = (html: string): string =>
  cheerio.load(html, null, false).root().text().trim();

describe('styled tags a connector card sends (#5812)', () => {
  it.each(['div', 'p', 'span', 'pre'])(
    'restores a styled %s instead of escaping it into text',
    (tag) => {
      const result = connectorBlock(
        `<${tag} style='color:red'>styled</${tag}>`
      );
      expect(result).toContain(`<${tag} style="color:red">styled</${tag}>`);
      expect(result).not.toContain(`&lt;${tag}`);
      expect(result).not.toContain(`&lt;/${tag}`);
    }
  );

  it('restores a bare tag with no attributes', () => {
    expect(connectorBlock('<div>plain</div>')).toBe('<div>plain</div>');
  });

  it('keeps class, dir and lang and drops event handlers and other attributes', () => {
    const result = connectorBlock(
      '<span class="hint" dir="rtl" lang="ar" id="x" onmouseover="alert(1)" style="color:red">t</span>'
    );
    expect(result).toContain(
      '<span class="hint" dir="rtl" lang="ar" style="color:red">t</span>'
    );
    expect(result).not.toContain('onmouseover');
    expect(result).not.toContain('id="x"');
  });

  it('drops an unquoted event handler', () => {
    const result = connectorBlock('<div onclick=alert(1)>t</div>');
    expect(result).toBe('<div>t</div>');
  });

  it('cannot break out of the style value into a new attribute', () => {
    const result = connectorBlock(
      '<span style=\'color:red" onclick="alert(1)\'>t</span>'
    );
    expect(result).toContain(
      '<span style="color:red&quot; onclick=&quot;alert(1)">t</span>'
    );
    expect(result).not.toContain('onclick="');
  });

  it('keeps a quoted font name and the declarations after it', () => {
    const result = connectorBlock(
      '<span style="font-family:&quot;Arial&quot;; color:red">t</span>'
    );
    const span = cheerio.load(result, null, false)('span');
    expect(span.attr('style')).toBe('font-family:"Arial";color:red');
    expect(span.text()).toBe('t');
  });

  it('still escapes a script next to a styled tag', () => {
    const result = connectorBlock(
      '<div style="color:red">a</div><script>alert(1)</script>'
    );
    expect(result).toContain('<div style="color:red">a</div>');
    expect(result).not.toContain('<script');
    expect(result).toContain('&lt;script&gt;');
  });

  it('does not restore a tag that merely starts with an allowed name', () => {
    const result = connectorBlock(
      '<divider>a</divider><preview>b</preview><spanner>c</spanner>'
    );
    expect(result).not.toMatch(/<(divider|preview|spanner)/);
    expect(result).toContain('&lt;divider&gt;');
  });

  it('keeps markup written inside inline code as text', () => {
    const result = connectorBlock('Use `<div style="color:red">` here');
    expect(result).toBe(
      '<p>Use <code>&lt;div style=&quot;color:red&quot;&gt;</code> here</p>\n'
    );
  });

  it('keeps markup written inside a fenced code block as text', () => {
    const result = connectorBlock('```\n<span>x</span>\n```');
    expect(result).toContain('&lt;span&gt;x&lt;/span&gt;');
    expect(elementNames(result)).toEqual(['pre', 'code']);
  });

  it('restores styled tags in the inline (front) render too', () => {
    expect(connectorInline('<span style="color:red">t</span>')).toBe(
      '<span style="color:red">t</span>'
    );
  });

  it('pairs tags across markdown emphasis in the same paragraph', () => {
    const result = connectorBlock('<span style="color:red">**bold**</span>');
    expect(result).toBe(
      '<p><span style="color:red"><strong>bold</strong></span></p>\n'
    );
  });

  it('unwraps a paragraph that only holds a styled block tag', () => {
    const result = connectorBlock("<p style='font-size:22px'><b>Hi</b></p>");
    expect(result).toBe('<p style="font-size:22px"><b>Hi</b></p>');
  });
});

describe('multi-line pre a connector card sends', () => {
  it('keeps blank lines and indentation inside one pre', () => {
    const code = 'def f():\n    return 1\n\nprint(f())';
    expect(connectorBlock(`<pre>${code}</pre>`)).toBe(`<pre>${code}</pre>`);
  });

  it('adds no line break tags inside the pre', () => {
    expect(connectorBlock('<pre>a\nb</pre>')).toBe('<pre>a\nb</pre>');
  });

  it('keeps a line that starts with a hash inside the pre', () => {
    const [, back] = serializeCardsToMarkdown([
      { front: 'Q', back: '<pre style="color:red"># comment\nx = 1</pre>' },
    ]).split('\n\n');
    expect(markdownToHTML(back)).toBe(
      '<pre style="color:red"># comment\nx = 1</pre>'
    );
  });

  it('keeps the newlines of a pre on the front', () => {
    const [heading] = serializeCardsToMarkdown([
      { front: 'What prints?\n<pre>a\n  b</pre>', back: 'A' },
    ]).split('\n\n');
    expect(markdownToInlineHTML(heading.replace(/^## /, ''))).toBe(
      'What prints? <pre>a\n  b</pre>'
    );
  });

  it('sanitizes what the pre holds', () => {
    const result = connectorBlock(
      '<pre><span style="color:red">x</span>\n<script>alert(1)</script></div>\n<img src=x onerror=alert(1)></pre>'
    );
    expect(result).not.toContain('<script');
    expect(result).not.toContain('onerror');
    expect(result).not.toContain('</div>');
    expect(result).toContain('<span style="color:red">x</span>');
    expect(elementNames(result)[0]).toBe('pre');
  });

  it('keeps an unclosed pre as text and restores the span after it', () => {
    const result = connectorBlock('<pre>a\n\n<span>b</span>');
    expect(elementNames(result)).toEqual(['p', 'p', 'span']);
    expect(visibleText(result)).toContain('<pre>a');
  });

  it('restores styled spans inside a pre up to 256 tags', () => {
    const body = '<span style="color:red">x</span>'.repeat(128);
    const result = connectorBlock(`<pre>${body}</pre>`);
    expect(elementNames(result)).toEqual(['pre', ...Array(128).fill('span')]);
  });

  it('keeps a pre with more than 256 tags inside as text', () => {
    const input = `<pre>${'<span>x</span>'.repeat(129)}</pre>`;
    const result = connectorBlock(input);
    expect(elementNames(result)).toEqual(['p']);
    expect(visibleText(result)).toBe(input);
  });
});

describe('styled tags in link and image targets', () => {
  const hrefOf = (html: string, selector: string, name: string) =>
    cheerio.load(html, null, false)(selector).attr(name);

  it('encodes a tag in a link target the way an upload does', () => {
    const input = '[l](https://x.com/<span>a</span>)';
    expect(hrefOf(connectorBlock(input), 'a', 'href')).toBe(
      hrefOf(markdownToHTML(input), 'a', 'href')
    );
    expect(hrefOf(connectorBlock(input), 'a', 'href')).toBe(
      'https://x.com/%3Cspan%3Ea%3C/span%3E'
    );
  });

  it('encodes a tag in an image source the way an upload does', () => {
    const input = '![a](https://x.com/<span>.png)';
    expect(hrefOf(connectorBlock(input), 'img', 'src')).toBe(
      'https://x.com/%3Cspan%3E.png'
    );
  });

  it('keeps the marker out of an autolink', () => {
    const result = connectorBlock('<https://x.com/<span>>');
    expect(hrefOf(result, 'a', 'href')).toBe('https://x.com/%3Cspan%3E');
    expect(visibleText(result)).toBe('https://x.com/<span>');
    expect(result).not.toContain('%EE%80');
  });
});

describe('a paragraph of several styled blocks', () => {
  it('unwraps adjacent paragraph pairs', () => {
    expect(connectorBlock('<p>a</p><p>b</p>')).toBe('<p>a</p><p>b</p>');
  });

  it('unwraps blocks on separate lines without adding line breaks', () => {
    expect(connectorBlock('<div>A</div>\n<div>B</div>')).toBe(
      '<div>A</div>\n<div>B</div>'
    );
  });

  it('keeps the paragraph when text sits between the blocks', () => {
    expect(connectorBlock('<div>A</div> and <div>B</div>')).toBe(
      '<p><div>A</div> and <div>B</div></p>\n'
    );
  });
});

describe('unbalanced styled tags a connector card sends', () => {
  it('keeps stray closing tags as text so they cannot close the card template', () => {
    const result = connectorBlock('answer</div></div>');
    expect(elementNames(result)).toEqual(['p']);
    expect(visibleText(result)).toBe('answer</div></div>');
  });

  it('keeps an opening tag with no closing tag as text', () => {
    const result = connectorBlock('<div style="color:red">open');
    expect(elementNames(result)).toEqual(['p']);
    expect(visibleText(result)).toBe('<div style="color:red">open');
  });

  it('keeps a misnested inner tag as text and restores the outer pair', () => {
    const result = connectorBlock('<div><span>a</div>');
    const $ = cheerio.load(result, null, false);
    expect(elementNames(result)).toEqual(['div']);
    expect($('div').text()).toBe('<span>a');
  });

  it('does not pair tags across paragraphs', () => {
    const result = connectorBlock('<div>a\n\nb</div>');
    expect(elementNames(result)).toEqual(['p', 'p']);
    expect(visibleText(result)).toContain('<div>a');
  });
});
