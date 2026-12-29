const NOTION_HOST = /^(?:[a-z0-9-]+\.)?notion\.(?:so|site|com)$/i;
const PAGE_ID =
  /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function notionPageLink(id: string): string {
  return `https://www.notion.so/${id.replaceAll('-', '').toLowerCase()}`;
}

export function notionLinkWithoutTitle(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!NOTION_HOST.test(parsed.hostname)) return null;
  const lastSegment = parsed.pathname.split('/').findLast(Boolean) ?? '';
  const match = PAGE_ID.exec(lastSegment);
  if (match == null) return null;
  return notionPageLink(match[1]);
}
