import type { AnkiNoteType } from './exportNoteTypeToApkg';
import { extractFieldRefs } from './validateTemplateFields';

export const MAX_RENAMED_TEMPLATE_BYTES = 1024 * 1024;

const FIELD_TAG_PATTERN = /\{\{([^{}]+)\}\}/g;

export class RenamedTemplatesTooLargeError extends Error {
  constructor() {
    super(
      'The card templates are too long to export. Shorten them and try again.'
    );
    this.name = 'RenamedTemplatesTooLargeError';
  }
}

function ankiNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function suffixed(base: string, n: number): string {
  return n === 1 ? `${base}+` : `${base}+${n}`;
}

function findRenames(names: string[]): Map<string, string> {
  const original = new Set(names.map(ankiNameKey));
  const taken = new Set<string>();
  const nextSuffix = new Map<string, number>();
  const renames = new Map<string, string>();
  for (const name of names) {
    const baseKey = ankiNameKey(name);
    if (taken.has(baseKey)) {
      const base = name.trim();
      for (let n = nextSuffix.get(baseKey) ?? 1; ; n++) {
        const candidate = suffixed(base, n);
        const key = ankiNameKey(candidate);
        if (!taken.has(key) && !original.has(key)) {
          renames.set(name, candidate);
          taken.add(key);
          nextSuffix.set(baseKey, n + 1);
          break;
        }
      }
    } else {
      taken.add(baseKey);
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

function templateBytes(noteType: AnkiNoteType): number {
  let total = 0;
  for (const t of noteType.tmpls) {
    for (const html of [t.qfmt, t.afmt, t.bqfmt ?? '', t.bafmt ?? '']) {
      total += Buffer.byteLength(html);
    }
  }
  return total;
}

export function withUniqueFieldNames(noteType: AnkiNoteType): AnkiNoteType {
  const renames = findRenames(noteType.flds.map((f) => f.name));
  if (renames.size === 0) return noteType;
  if (templateBytes(noteType) > MAX_RENAMED_TEMPLATE_BYTES) {
    throw new RenamedTemplatesTooLargeError();
  }
  const renamed = {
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
  if (templateBytes(renamed) > MAX_RENAMED_TEMPLATE_BYTES) {
    throw new RenamedTemplatesTooLargeError();
  }
  return renamed;
}
