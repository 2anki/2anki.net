import * as cheerio from 'cheerio';
import { markdownToHTML } from '../markdown';
import { markConnectorStyledTags } from './connectorStyledTags';

const connectorBlock = (input: string) =>
  markdownToHTML(markConnectorStyledTags(input));

describe('styled tags a connector card sends — unsafe styles', () => {
  it.each([
    '<span style="background:url(\'javascript:alert(1)\')">t</span>',
    '<span style="width: expr/**/ession(mk)">t</span>',
  ])('drops the scriptable style from %s', (input) => {
    const span = cheerio.load(connectorBlock(input), null, false)('span');

    expect(span.attr('style')).toBeUndefined();
    expect(span.text()).toBe('t');
  });

  it('keeps a color and font-weight style', () => {
    const span = cheerio.load(
      connectorBlock('<span style="color:red;font-weight:bold">t</span>'),
      null,
      false
    )('span');

    expect(span.attr('style')).toBe('color:red;font-weight:bold');
  });

  it('keeps a style that carries a CSS comment, without the comment', () => {
    const span = cheerio.load(
      connectorBlock('<span style="color:red /* accent */">t</span>'),
      null,
      false
    )('span');

    expect(span.attr('style')).toBe('color:red');
  });
});
