import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import { markdownToHTML, markdownToInlineHTML } from './markdown';

const parse = (html: string) => cheerio.load(html, null, false);

const eventHandlerAttributes = (html: string): string[] => {
  const $ = parse(html);
  return $('*')
    .toArray()
    .filter(isTag)
    .flatMap((element) =>
      Object.keys(element.attribs).filter((name) =>
        name.toLowerCase().startsWith('on')
      )
    );
};

const elementNames = (html: string): string[] => {
  const $ = parse(html);
  return $('*')
    .toArray()
    .filter(isTag)
    .map((element) => element.tagName.toLowerCase())
    .filter((name) => name !== 'p');
};

const renderers = [
  ['markdownToHTML', (input: string) => markdownToHTML(input)],
  ['markdownToInlineHTML', markdownToInlineHTML],
] as const;

describe.each(renderers)('%s attribute-context injection', (_, render) => {
  it('keeps a styled tag inside image alt text out of the markup', () => {
    const html = render(
      '![<span class="x onerror=alert(1) ">](a.png)<span style="color:red">t</span>'
    );
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html).filter((name) => name === 'span')).toEqual([
      'span',
    ]);
    expect(parse(html)('img').attr('alt')).toBe(
      '<span class="x onerror=alert(1) ">'
    );
  });

  it('keeps a styled tag inside a link title out of the markup', () => {
    const html = render(
      '[t](https://example.com "<span class=\'x onmouseover=alert(1) \'>")'
    );
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html)).toEqual(['a']);
    expect(parse(html)('a').attr('title')).toBe(
      "<span class='x onmouseover=alert(1) '>"
    );
  });

  it('keeps a styled tag inside an image title out of the markup', () => {
    const html = render('![a](b.png "<span class=\'x onerror=alert(1) \'>")');
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html)).toEqual(['img']);
    expect(parse(html)('img').attr('title')).toBe(
      "<span class='x onerror=alert(1) '>"
    );
  });

  it('keeps a raw img inside image alt text out of the markup', () => {
    const html = render('![<img src="x.png onerror=alert(1)">](a.png)');
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html)).toEqual(['img']);
  });

  it('does not turn a double-encoded img in class into a live tag', () => {
    const html = render(
      '<span class="&amp;lt;img src=\'x.png onerror=alert(1)\'&amp;gt;">t</span>'
    );
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html)).not.toContain('img');
  });

  it('does not turn a double-encoded img in style into a live tag', () => {
    const html = render(
      '<span style="&amp;lt;img src=\'x.png onerror=alert(1)\'&amp;gt;">t</span>'
    );
    expect(eventHandlerAttributes(html)).toEqual([]);
    expect(elementNames(html)).not.toContain('img');
  });

  it.each([
    '&lt;img src=x.png&gt;',
    '&#60;img src=x.png&#62;',
    '&#x3C;img src=x.png&#x3e;',
    '&#0060;img src=x.png&#00062',
    '&#X003c;img src=x.png&#x003E',
  ])('rejects a styled tag whose attribute decodes to markup: %s', (value) => {
    const html = render(
      `<span class="${value.replaceAll('&', '&amp;')}">t</span>`
    );
    expect(elementNames(html)).toEqual([]);
    expect(eventHandlerAttributes(html)).toEqual([]);
  });

  it('keeps a card-safe tag written inside inline code as text', () => {
    const html = render('Use `<b>` for bold');
    expect(elementNames(html)).toEqual(['code']);
    expect(html).toContain('<code>&lt;b&gt;</code>');
  });
});
