import * as cheerio from 'cheerio';

const PARAGRAPH = ' ';

const LINK_START = '\uE000';
const LINK_END = '\uE001';
const LINK_MARKER = /\uE000(\d+)\uE001/g;
const LONE_LINK = /^\uE000\d+\uE001$/;
const TOUCHING_LINKS = /\uE001\uE000/g;
const MARKER_CHARACTERS = /[\uE000\uE001]/g;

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
    .replace(LINK_MARKER, (_marker, index) => {
      const link = links[Number(index)];
      return link ? writtenLink(link, isAlone) : '';
    });
}

export function htmlToPlainText(html: string): string {
  const $ = cheerio.load(html);
  const links: Link[] = [];
  $('body')
    .find('*')
    .addBack()
    .contents()
    .each((_index, node) => {
      if (node.type === 'text') {
        node.data = node.data.replace(MARKER_CHARACTERS, '');
      }
    });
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
