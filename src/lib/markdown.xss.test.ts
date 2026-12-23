import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import { markdownToHTML, markdownToInlineHTML } from './markdown';
import { markConnectorStyledTags } from './markdown/connectorStyledTags';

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
  ['upload markdownToHTML', (input: string) => markdownToHTML(input), 0],
  ['upload markdownToInlineHTML', markdownToInlineHTML, 0],
  [
    'connector markdownToHTML',
    (input: string) => markdownToHTML(markConnectorStyledTags(input)),
    1,
  ],
  [
    'connector markdownToInlineHTML',
    (input: string) => markdownToInlineHTML(markConnectorStyledTags(input)),
    1,
  ],
] as const;

const imageSources = (html: string): string[] =>
  parse(html)('img')
    .toArray()
    .map((element) => parse(html)(element).attr('src') ?? '');

describe.each(renderers)(
  '%s attribute-context injection',
  (_, render, liveStyledTags) => {
    it('keeps a styled tag inside image alt text out of the markup', () => {
      const html = render(
        '![<span class="x onerror=alert(1) ">](a.png)<span style="color:red">t</span>'
      );
      expect(eventHandlerAttributes(html)).toEqual([]);
      expect(elementNames(html).filter((name) => name === 'span')).toHaveLength(
        liveStyledTags
      );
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
    ])(
      'rejects a styled tag whose attribute decodes to markup: %s',
      (value) => {
        const html = render(
          `<span class="${value.replaceAll('&', '&amp;')}">t</span>`
        );
        expect(elementNames(html)).not.toContain('img');
        expect(eventHandlerAttributes(html)).toEqual([]);
      }
    );

    it.each([
      '&lt;img src=x.png&gt;',
      '&#60;img src=x.png&#62;',
      '&#x3C;img src=x.png&#x3e;',
    ])(
      'rejects a styled tag whose attribute holds encoded markup: %s',
      (value) => {
        const html = render(`<span class="${value}">t</span>`);
        expect(elementNames(html)).toEqual([]);
        expect(eventHandlerAttributes(html)).toEqual([]);
      }
    );

    it.each([
      '<img src="javascript&amp;#58;alert(1)">',
      '<img src="javascript&amp;colon;alert(1)">',
    ])(
      'does not let an encoded colon smuggle a javascript src: %s',
      (input) => {
        const sources = imageSources(render(input));
        expect(sources.filter((src) => /^\s*javascript:/i.test(src))).toEqual(
          []
        );
      }
    );

    it('keeps a card-safe tag written inside inline code as text', () => {
      const html = render('Use `<b>` for bold');
      expect(elementNames(html)).toEqual(['code']);
      expect(html).toContain('<code>&lt;b&gt;</code>');
    });

    it('keeps a card-safe tag written inside a fenced code block as text', () => {
      const html = render('```\n<b>x</b>\n```');
      expect(elementNames(html)).not.toContain('b');
      expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    });
  }
);
