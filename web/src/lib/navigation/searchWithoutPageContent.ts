const PAGE_CONTENT_PARAMS = ['q', 'title'];

export function searchWithoutPageContent(search: string): string {
  const params = new URLSearchParams(search);
  for (const name of PAGE_CONTENT_PARAMS) {
    params.delete(name);
  }
  const query = params.toString();
  return query === '' ? '' : `?${query}`;
}
