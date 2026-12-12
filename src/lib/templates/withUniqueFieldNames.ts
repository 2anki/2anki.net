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

function* uniqueCandidates(name: string): Generator<string> {
  const base = name.trim();
  yield `${base}+`;
  for (let n = 2; ; n++) {
    yield `${base}+${n}`;
  }
}

function findRenames(names: string[]): Map<string, string> {
  const original = new Set(names.map(ankiNameKey));
  const taken = new Set<string>();
  const renames = new Map<string, string>();
  for (const name of names) {
    if (taken.has(ankiNameKey(name))) {
      for (const candidate of uniqueCandidates(name)) {
        const key = ankiNameKey(candidate);
        if (!taken.has(key) && !original.has(key)) {
          renames.set(name, candidate);
          taken.add(key);
          break;
        }
      }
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
