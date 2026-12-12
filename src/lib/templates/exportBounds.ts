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
  if (Buffer.byteLength(JSON.stringify(previewData)) > MAX_EXPORT_PREVIEW_BYTES) {
    return {
      ok: false,
      message:
        'The example card text is too long to export. Shorten it and try again.',
    };
  }
  return { ok: true };
}
