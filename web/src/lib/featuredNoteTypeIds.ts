export const FEATURED_NOTE_TYPE_IDS = [
  'community-anking-io',
  'community-prettify-dracula',
  'community-french-delights',
  'official-n2a-basic',
  'official-material-basic',
  'official-n2a-cloze',
] as const;

export function featuredNoteTypeRank(id: string): number {
  const index = (FEATURED_NOTE_TYPE_IDS as readonly string[]).indexOf(id);
  return index === -1 ? FEATURED_NOTE_TYPE_IDS.length : index;
}
