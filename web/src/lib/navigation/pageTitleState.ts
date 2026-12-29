export interface PageTitleState {
  pageTitle: string;
}

export function pageTitleState(
  title: string | null | undefined
): PageTitleState | undefined {
  if (title == null || title === '') return undefined;
  return { pageTitle: title };
}

export function pageTitleFromState(state: unknown): string | null {
  if (typeof state !== 'object' || state == null) return null;
  if (!('pageTitle' in state)) return null;
  const { pageTitle } = state;
  return typeof pageTitle === 'string' && pageTitle !== '' ? pageTitle : null;
}
