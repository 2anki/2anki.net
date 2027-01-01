import { TemplateFile } from '../types';
import { ownValue } from '../../../misc/ownValue';

const STORAGE_KEY_BY_BASE_TYPE: Record<string, string> = {
  basic: 'n2a-basic',
  cloze: 'n2a-cloze',
  input: 'n2a-input',
};

interface SavedCardTemplate {
  qfmt?: unknown;
  afmt?: unknown;
}

interface SavedNoteType {
  flds?: { name?: unknown }[];
  tmpls?: SavedCardTemplate[];
  css?: unknown;
}

interface SavedNoteTypeEntry {
  tags?: unknown;
  name?: unknown;
  baseType?: unknown;
  noteType?: SavedNoteType;
}

function isTemplateFile(entry: unknown): entry is TemplateFile {
  if (entry == null || typeof entry !== 'object') {
    return false;
  }
  const candidate = entry as Partial<TemplateFile>;
  return (
    typeof candidate.storageKey === 'string' &&
    typeof candidate.front === 'string' &&
    typeof candidate.back === 'string'
  );
}

// A saved gallery copy is also a fallback candidate when the selected model
// is missing. Never substitute a card with fields the exporter cannot supply.
const COMMUNITY_FIELDS: Record<string, string[]> = {
  'n2a-basic': ['Front', 'Back', 'MyMedia'],
  'n2a-cloze': ['Text', 'Extra', 'MyMedia'],
  'n2a-input': ['Front', 'Back', 'Input', 'MyMedia'],
};

function fromSavedNoteType(entry: unknown): TemplateFile | null {
  if (entry == null || typeof entry !== 'object') {
    return null;
  }
  const candidate = entry as SavedNoteTypeEntry;
  const storageKey =
    typeof candidate.baseType === 'string'
      ? ownValue(STORAGE_KEY_BY_BASE_TYPE, candidate.baseType)
      : undefined;
  if (storageKey == null) {
    return null;
  }
  if (Array.isArray(candidate.tags) && candidate.tags.includes('community')) {
    const fields = candidate.noteType?.flds;
    if (
      candidate.noteType?.tmpls?.length !== 1 ||
      !Array.isArray(fields) ||
      !fields.length ||
      !fields.every(
        (field) =>
          typeof field?.name === 'string' &&
          COMMUNITY_FIELDS[storageKey].includes(field.name)
      )
    )
      return null;
  }
  const card = candidate.noteType?.tmpls?.[0];
  if (
    card == null ||
    typeof card.qfmt !== 'string' ||
    typeof card.afmt !== 'string'
  ) {
    return null;
  }
  return {
    parent: '',
    name: typeof candidate.name === 'string' ? candidate.name : '',
    front: card.qfmt,
    back: card.afmt,
    styling:
      typeof candidate.noteType?.css === 'string' ? candidate.noteType.css : '',
    storageKey,
  };
}

/**
 * The templates column holds two payload shapes: the legacy template editor
 * saved a bare TemplateFile[] keyed by storageKey, while the note-type editor
 * saves { templates: [{ name, baseType, noteType }], hiddenIds }. Both must
 * resolve, or custom note types silently fall back to the defaults.
 */
export function normalizeStoredTemplates(payload: unknown): TemplateFile[] {
  let entries: unknown[];
  if (Array.isArray(payload)) {
    entries = payload;
  } else {
    const wrapped = (payload as { templates?: unknown } | null)?.templates;
    entries = Array.isArray(wrapped) ? wrapped : [];
  }
  return entries
    .map((entry) => (isTemplateFile(entry) ? entry : fromSavedNoteType(entry)))
    .filter((entry): entry is TemplateFile => entry != null);
}

export function pickCustomTemplate(
  templates: TemplateFile[],
  storageKey: string,
  preferredName?: string
): TemplateFile | null {
  const candidates = templates.filter((tm) => tm.storageKey === storageKey);
  const namedMatch = candidates.find((tm) => tm.name === preferredName);
  return namedMatch ?? candidates[0] ?? null;
}
