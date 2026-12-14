import * as cheerio from 'cheerio';

const PARAGRAPH = ' ';

const LINK_START = '';
const LINK_END = '';
const LINK_MARKER = /(\d+)/g;
const LONE_LINK = /^\d+$/;
const TOUCHING_LINKS = //g;

interface Link {
  label: string;
  href: string;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function writtenLink({ label, href }: Link, isAlone: boolean): string {
  const address = href.replace(/^mailto:/, '');
  if (label === '' || address === label || address === `https://${label}`) {
    return address;
  }
  return isAlone ? `${label}: ${address}` : `${label} (${address})`;
}

function writeLinks(paragraph: string, links: Link[]): string {
  const isAlone = LONE_LINK.test(paragraph);
  return paragraph
    .replace(TOUCHING_LINKS, () => `${LINK_END} ${LINK_START}`)
    .replace(LINK_MARKER, (_marker, index) =>
      writtenLink(links[Number(index)], isAlone)
    );
}

export function htmlToPlainText(html: string): string {
  const $ = cheerio.load(html);
  const links: Link[] = [];
  $('a[href]').each((index, el) => {
    const anchor = $(el);
    links.push({
      label: collapse(anchor.text()),
      href: anchor.attr('href') ?? '',
    });
    anchor.text(`${LINK_START}${index}${LINK_END}`);
  });
  $('br').replaceWith(PARAGRAPH);
  $('p, div, h1, h2, h3, li, td').prepend(PARAGRAPH).append(PARAGRAPH);
  return $('body')
    .text()
    .split(PARAGRAPH)
    .map(collapse)
    .filter((paragraph) => paragraph !== '')
    .map((paragraph) => writeLinks(paragraph, links))
    .join('\n\n');
}
