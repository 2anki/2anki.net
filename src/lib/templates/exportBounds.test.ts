import {
  MAX_EXPORT_FIELDS,
  MAX_EXPORT_PREVIEW_BYTES,
  MAX_EXPORT_TEMPLATES,
  checkExportBounds,
} from './exportBounds';

const items = (count: number) => Array.from({ length: count }, () => ({}));

const cardTypes = (count: number) =>
  Array.from({ length: count }, () => ({ qfmt: '{{Front}}', afmt: '' }));

const fields = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ name: `Field ${i}` }));

const previewOfBytes = (bytes: number) => {
  const envelope = JSON.stringify({ Front: '' }).length;
  return { Front: 'x'.repeat(bytes - envelope) };
};

describe('checkExportBounds', () => {
  it('accepts a note type exactly at every cap', () => {
    expect(
      checkExportBounds(
        { tmpls: cardTypes(MAX_EXPORT_TEMPLATES), flds: fields(MAX_EXPORT_FIELDS) },
        previewOfBytes(MAX_EXPORT_PREVIEW_BYTES)
      )
    ).toEqual({ ok: true });
  });

  it('counts example text in bytes, so multi-byte characters cannot slip past', () => {
    const result = checkExportBounds(
      { tmpls: items(1), flds: items(1) },
      { Front: 'é'.repeat(MAX_EXPORT_PREVIEW_BYTES / 2) }
    );
    expect(result.ok).toBe(false);
  });
});
