import type { AnkiNoteType } from './exportNoteTypeToApkg';
import { extractFieldRefs } from './validateTemplateFields';

const FIELD_TAG_PATTERN = /\{\{([^{}]+)\}\}/g;

function ankiNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function findRenames(names: string[]): Map<string, string> {
  const original = new Set(names.map(ankiNameKey));
  const taken = new Set<string>();
  const renames = new Map<string, string>();
  for (const name of names) {
    if (taken.has(ankiNameKey(name))) {
      let unique = `${name.trim()}+`;
      while (
        taken.has(ankiNameKey(unique)) ||
        original.has(ankiNameKey(unique))
      ) {
        unique += '+';
      }
      renames.set(name, unique);
      taken.add(ankiNameKey(unique));
    } else {
      taken.add(ankiNameKey(name));
    }
  }
  return renames;
}

function renameRefs(html: string, renames: Map<string, string>): string {
  return html.replace(FIELD_TAG_PATTERN, (tag: string) => {
    const [ref] = extractFieldRefs(tag);
    const renamed = renames.get(ref);
    if (renamed == null) return tag;
    const at = tag.lastIndexOf(ref);
    return tag.slice(0, at) + renamed + tag.slice(at + ref.length);
  });
}

export function withUniqueFieldNames(noteType: AnkiNoteType): AnkiNoteType {
  const renames = findRenames(noteType.flds.map((f) => f.name));
  if (renames.size === 0) return noteType;
  return {
    ...noteType,
    flds: noteType.flds.map((f) => ({
      ...f,
      name: renames.get(f.name) ?? f.name,
    })),
    tmpls: noteType.tmpls.map((t) => ({
      ...t,
      qfmt: renameRefs(t.qfmt, renames),
      afmt: renameRefs(t.afmt, renames),
      bqfmt: renameRefs(t.bqfmt ?? '', renames),
      bafmt: renameRefs(t.bafmt ?? '', renames),
    })),
  };
}
