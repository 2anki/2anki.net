import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';

import { loadCardFragment } from '../../../lib/parser/loadCardHtml';
import { detectFieldColumns } from './tabularRows';

function firstRowOf(dom: CheerioAPI, table: Element): Element | undefined {
  return dom(table).children('tbody').addBack().children('tr').first().get(0);
}

function unmarkedFieldNameCells(
  dom: CheerioAPI,
  table: Element
): Element[] | null {
  if (dom(table).children('thead').length > 0) return null;
  const row = firstRowOf(dom, table);
  if (row == null) return null;
  const cells = dom(row).children('td, th').toArray();
  if (cells.length === 0 || cells.some((cell) => cell.name !== 'td')) {
    return null;
  }
  const texts = cells.map((cell) => dom(cell).text());
  return detectFieldColumns(texts) == null ? null : cells;
}

export function markWordTableHeaderRows(html: string): string {
  if (!html.includes('<table')) return html;
  const dom = loadCardFragment(html);
  let marked = false;
  for (const table of dom('table').toArray()) {
    const cells = unmarkedFieldNameCells(dom, table);
    if (cells == null) continue;
    for (const cell of cells) {
      cell.name = 'th';
    }
    marked = true;
  }
  return marked ? dom.html() : html;
}
