import type { DeckRow } from './toDeckRows';

export interface SelectableDeck {
  key: string;
  name: string;
}

export const MAX_SELECTED_DECKS = 20;

const APKG_KEY = /\.apkg$/i;

export function selectableDeck(row: DeckRow): SelectableDeck | null {
  if (row.kind === 'file') {
    const { key, filename } = row.upload;
    return APKG_KEY.test(key) ? { key, name: filename } : null;
  }
  if (row.kind !== 'job') return null;
  const { status, type, download_key: key, title } = row.job;
  if (status !== 'done' || type === 'apkg_import') return null;
  if (key == null || !APKG_KEY.test(key)) return null;
  return { key, name: title ?? key };
}
