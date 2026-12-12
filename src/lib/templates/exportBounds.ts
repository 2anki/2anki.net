export const MAX_EXPORT_TEMPLATES = 50;
export const MAX_EXPORT_FIELDS = 100;
export const MAX_EXPORT_PREVIEW_BYTES = 512 * 1024;

interface ExportShape {
  tmpls: unknown[];
  flds: unknown[];
}

export type ExportBoundsResult = { ok: true } | { ok: false; message: string };

export function checkExportBounds(
  noteType: ExportShape,
  previewData: object
): ExportBoundsResult {
  if (noteType.tmpls.length > MAX_EXPORT_TEMPLATES) {
    return {
      ok: false,
      message: `A note type can have at most ${MAX_EXPORT_TEMPLATES} card types. Remove some and try again.`,
    };
  }
  if (noteType.flds.length > MAX_EXPORT_FIELDS) {
    return {
      ok: false,
      message: `A note type can have at most ${MAX_EXPORT_FIELDS} fields. Remove some and try again.`,
    };
  }
  if (!noteType.tmpls.every(hasTextTemplates)) {
    return {
      ok: false,
      message:
        'Every card type needs text templates. Fix the note type and try again.',
    };
  }
  if (
    !noteType.flds.every(hasStringName) ||
    Object.values(previewData).some(isNestedValue)
  ) {
    return {
      ok: false,
      message:
        'Every field needs a text name and plain text examples. Fix the note type and try again.',
    };
  }
  if (hasDuplicateFieldNames(noteType.flds)) {
    return {
      ok: false,
      message:
        'Two fields in this note type have the same name. Rename one and try again.',
    };
  }
  if (
    Buffer.byteLength(JSON.stringify(previewData)) > MAX_EXPORT_PREVIEW_BYTES ||
    expandedPreviewBytes(noteType.flds, previewData) > MAX_EXPORT_PREVIEW_BYTES
  ) {
    return {
      ok: false,
      message:
        'The example card text is too long to export. Shorten it and try again.',
    };
  }
  return { ok: true };
}

function isPlainValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function isNestedValue(value: unknown): boolean {
  if (Array.isArray(value)) return !value.every(isPlainValue);
  return typeof value === 'object' && value !== null;
}

export function previewValueAsText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    (Array.isArray(value) && value.every(isPlainValue))
  ) {
    return String(value);
  }
  return '';
}

function hasTextTemplates(template: unknown): boolean {
  const { qfmt, afmt, bqfmt, bafmt } = (template ?? {}) as Record<
    string,
    unknown
  >;
  return (
    typeof qfmt === 'string' &&
    typeof afmt === 'string' &&
    (bqfmt == null || typeof bqfmt === 'string') &&
    (bafmt == null || typeof bafmt === 'string')
  );
}

function hasStringName(field: unknown): boolean {
  return typeof (field as { name?: unknown } | null)?.name === 'string';
}

function fieldName(field: unknown): string {
  const name = (field as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : '';
}

function hasDuplicateFieldNames(flds: unknown[]): boolean {
  const seen = new Set<string>();
  for (const field of flds) {
    const name = fieldName(field);
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

function expandedPreviewBytes(flds: unknown[], previewData: object): number {
  let total = 0;
  for (const field of flds) {
    const name = fieldName(field);
    const value = Object.prototype.hasOwnProperty.call(previewData, name)
      ? (previewData as Record<string, unknown>)[name]
      : '';
    total += Buffer.byteLength(previewValueAsText(value));
  }
  return total;
}
