import * as cheerio from 'cheerio';

const PARAGRAPH = ' ';

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function writtenLink(label: string, href: string): string {
  const address = href.replace(/^mailto:/, '');
  if (label === '' || address === label || address === `https://${label}`) {
    return address;
  }
  return `${label}: ${address}`;
}

export function htmlToPlainText(html: string): string {
  const $ = cheerio.load(html);
  $('a[href]').each((_, el) => {
    const anchor = $(el);
    anchor.text(
      writtenLink(collapse(anchor.text()), anchor.attr('href') ?? '')
    );
  });
  $('br').replaceWith(PARAGRAPH);
  $('p, div, h1, h2, h3, li, td').prepend(PARAGRAPH).append(PARAGRAPH);
  return $('body')
    .text()
    .split(PARAGRAPH)
    .map(collapse)
    .filter((paragraph) => paragraph !== '')
    .join('\n\n');
}
