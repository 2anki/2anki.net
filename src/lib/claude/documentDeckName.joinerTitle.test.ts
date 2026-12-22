import * as cheerio from 'cheerio';
import { chooseDocumentDeckName, readDocumentTitles } from './documentDeckName';

describe('a title that repeats the file name except for the final joiner', () => {
  const withJoiner = String.fromCodePoint(0xd05, 0xd35, 0xd28, 0xd4d, 0x200d);
  const withoutJoiner = withJoiner.slice(0, -1);

  it.each([
    ['the file name has the joiner', withoutJoiner, withJoiner],
    ['the title has the joiner', withJoiner, withoutJoiner],
  ])('counts as the file name when %s', (_case, title, fileStem) => {
    const titles = readDocumentTitles(cheerio.load(`<title>${title}</title>`));

    expect(chooseDocumentDeckName(titles, `${fileStem}.html`)).toMatchObject({
      fromFileName: true,
    });
  });
});
