import type { NoteTypeStarter } from './backend/templates';

// Night Mode predates the community tag and still has saved links under /official.
const legacyIds = new Set(['official-abhiyan-basic', 'official-abhiyan-cloze']);

export function isCommunityTemplate(starter: { id: string; tags?: string[] }) {
  return legacyIds.has(starter.id) || starter.tags?.includes('community');
}

// The upload and sync exporters provide fixed fields and one card template.
export function supportsCardOptions({ baseType, noteType }: NoteTypeStarter) {
  if (
    noteType?.tmpls?.length !== 1 ||
    !Array.isArray(noteType.flds) ||
    !noteType.flds.length
  )
    return false;
  let fields: string[];
  switch (baseType) {
    case 'basic':
      fields = ['Front', 'Back', 'MyMedia'];
      break;
    case 'cloze':
      fields = ['Text', 'Extra', 'MyMedia'];
      break;
    case 'input':
      fields = ['Front', 'Back', 'Input', 'MyMedia'];
      break;
    default:
      return false;
  }
  return noteType.flds.every((field) => fields.includes(field?.name));
}
