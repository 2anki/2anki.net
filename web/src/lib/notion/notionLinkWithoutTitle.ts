const NOTION_HOST = /^(?:[a-z0-9-]+\.)?notion\.(?:so|site)$/i;
const PAGE_ID =
  /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function notionLinkWithoutTitle(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!NOTION_HOST.test(parsed.hostname)) return url;
  const lastSegment = parsed.pathname.split('/').findLast(Boolean) ?? '';
  const match = PAGE_ID.exec(lastSegment);
  if (match == null) return url;
  return `https://www.notion.so/${match[1].replaceAll('-', '').toLowerCase()}`;
}
