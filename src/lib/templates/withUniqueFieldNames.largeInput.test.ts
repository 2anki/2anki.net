import type { AnkiNoteType } from './exportNoteTypeToApkg';
import {
  MAX_RENAMED_TEMPLATE_BYTES,
  RenamedTemplatesTooLargeError,
  withUniqueFieldNames,
} from './withUniqueFieldNames';
import { MAX_EXPORT_FIELDS } from './exportBounds';

function caseVariants(base: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const chars = [...base];
    for (let bit = 0; bit < 7; bit++) {
      if (i & (1 << bit)) chars[bit] = chars[bit].toUpperCase();
    }
    return chars.join('');
  });
}

function noteType(names: string[], qfmt: string): AnkiNoteType {
  return {
    id: 1,
    name: 'Many fields',
    type: 0,
    tmpls: [{ name: 'Card 1', ord: 0, qfmt, afmt: qfmt }],
    flds: names.map((name, ord) => ({ name, ord })),
    css: '',
  };
}

describe('withUniqueFieldNames on the largest export it allows', () => {
  it('gives every case variant of one long name the next free suffix', () => {
    const base = 'abcdefg' + 'x'.repeat(100_000);
    const names = caseVariants(base, MAX_EXPORT_FIELDS);

    const result = withUniqueFieldNames(noteType(names, `{{${names[0]}}}`));

    const renamed = result.flds.map((f) => f.name);
    expect(renamed[0]).toBe(names[0]);
    expect(renamed[1]).toBe(`${names[1]}+`);
    expect(renamed.slice(2).map((n) => n.slice(base.length))).toEqual(
      Array.from({ length: MAX_EXPORT_FIELDS - 2 }, (_, i) => `+${i + 2}`)
    );
    expect(new Set(renamed.map((n) => n.toLowerCase())).size).toBe(
      MAX_EXPORT_FIELDS
    );
  });

  it('tries each suffix once per name, not once per clash', () => {
    const names = caseVariants('abcdefg', MAX_EXPORT_FIELDS);
    const keyed = vi.spyOn(String.prototype, 'toLowerCase');

    try {
      withUniqueFieldNames(noteType(names, `{{${names[0]}}}`));
      expect(keyed.mock.calls.length).toBeLessThanOrEqual(
        4 * MAX_EXPORT_FIELDS
      );
    } finally {
      keyed.mockRestore();
    }
  });

  it('refuses templates already over the cap before rewriting any tag', () => {
    const names = caseVariants('abcdefg', MAX_EXPORT_FIELDS);
    const tags = names.map((n) => `{{${n}}}`).join('');
    const qfmt = tags.repeat(
      Math.ceil(MAX_RENAMED_TEMPLATE_BYTES / tags.length) + 1
    );

    expect(() => withUniqueFieldNames(noteType(names, qfmt))).toThrow(
      RenamedTemplatesTooLargeError
    );
  });
});
