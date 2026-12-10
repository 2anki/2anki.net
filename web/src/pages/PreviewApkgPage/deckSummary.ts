import type { ApkgDeckMeta } from '../../lib/backend/getApkgPreview';

export function cardListText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const node of doc.querySelectorAll('script, style')) {
    node.remove();
  }
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function sharedDeckName(
  decks: ReadonlyArray<ApkgDeckMeta>
): string | null {
  const roots = new Set(
    decks.map((deck) => deck.path[0] ?? deck.fullName.split('::')[0])
  );
  if (roots.size !== 1) return null;
  const [root] = roots;
  return root.trim().length > 0 ? root : null;
}
