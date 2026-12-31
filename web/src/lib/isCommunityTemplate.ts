import type { NoteTypeStarter } from './backend/templates';

// Night Mode predates the community tag and still has saved links under /official.
const legacyIds = new Set(['official-abhiyan-basic', 'official-abhiyan-cloze']);

export function isCommunityTemplate(starter: NoteTypeStarter) {
  return legacyIds.has(starter.id) || starter.tags?.includes('community');
}
