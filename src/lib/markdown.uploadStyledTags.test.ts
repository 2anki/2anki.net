import * as cheerio from 'cheerio';
import { isTag } from 'domhandler';
import { markdownToHTML, markdownToInlineHTML } from './markdown';
import { guessMarkdownCards } from './parser/guessMarkdownCards';

const load = (html: string) => cheerio.load(html, null, false);

const elementNames = (html: string): string[] =>
  load(html)('*')
    .toArray()
    .filter(isTag)
    .map((element) => element.tagName.toLowerCase());

describe('styled tags written in an uploaded markdown file stay text', () => {
  it('keeps a tag named in prose visible', () => {
    const html = markdownToHTML('Use the <div> element to group content.');
    expect(elementNames(html)).toEqual(['p']);
    expect(load(html).root().text().trim()).toBe(
      'Use the <div> element to group content.'
    );
  });

  it('keeps an answer that is only a tag name', () => {
    const result = guessMarkdownCards(
      'Q: Which element groups content?\nA: <div>'
    );
    const back = result?.notes[0].back ?? '';
    expect(elementNames(back)).toEqual(['p']);
    expect(load(back).root().text().trim()).toBe('<div>');
  });

  it('keeps an entity-escaped tag as text', () => {
    const html = markdownToHTML('Write &lt;div&gt; to group content.');
    expect(elementNames(html)).toEqual(['p']);
    expect(load(html).root().text().trim()).toBe(
      'Write <div> to group content.'
    );
  });

  it('does not open a pre inside a paragraph', () => {
    const html = markdownToHTML('<pre> keeps whitespace');
    expect(elementNames(html)).toEqual(['p']);
    expect(load(html).root().text().trim()).toBe('<pre> keeps whitespace');
  });

  it('keeps a README-style centred paragraph as text', () => {
    const html = markdownToHTML('<p align="center">Logo</p>');
    expect(elementNames(html)).toEqual(['p']);
    expect(load(html).root().text().trim()).toBe('<p align="center">Logo</p>');
  });

  it('keeps a styled span in a mindmap label as text', () => {
    const html = markdownToInlineHTML('<span style="color:red">node</span>');
    expect(elementNames(html)).toEqual([]);
    expect(load(html).root().text().trim()).toBe(
      '<span style="color:red">node</span>'
    );
  });
});
