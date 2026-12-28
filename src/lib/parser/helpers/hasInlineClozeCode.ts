import { loadCardDocument } from '../loadCardHtml';

export default function hasInlineClozeCode(html: string): boolean {
  if (!html.includes('<code')) {
    return false;
  }
  const dom = loadCardDocument(html);
  return dom('code')
    .toArray()
    .some((el) => dom(el).parents('pre').length === 0);
}
