import {
  MAX_EXPORT_FIELDS,
  MAX_EXPORT_PREVIEW_BYTES,
  checkExportBounds,
} from './exportBounds';

const oneCardType = [{ qfmt: '{{Front}}', afmt: '{{Front}}' }];

describe('checkExportBounds with repeated field names', () => {
  it('refuses 100 identically named fields sharing one large example value', () => {
    const flds = Array.from({ length: MAX_EXPORT_FIELDS }, () => ({
      name: 'Front',
    }));
    const previewData = { Front: 'x'.repeat(MAX_EXPORT_PREVIEW_BYTES / 2) };

    expect(checkExportBounds({ tmpls: oneCardType, flds }, previewData)).toEqual(
      {
        ok: false,
        message:
          'Two fields in this note type have the same name. Rename one and try again.',
      }
    );
  });

  it.each([
    ['case', 'Front', 'front'],
    ['surrounding spaces', 'Front', 'Front '],
  ])('accepts two field names that differ only in %s', (_label, a, b) => {
    const result = checkExportBounds(
      { tmpls: oneCardType, flds: [{ name: a }, { name: b }] },
      { [a]: 'a', [b]: 'b' }
    );

    expect(result).toEqual({ ok: true });
  });

  it('caps the summed example text of names that differ only in case', () => {
    const value = 'x'.repeat(MAX_EXPORT_PREVIEW_BYTES / 2);
    const result = checkExportBounds(
      { tmpls: oneCardType, flds: [{ name: 'Front' }, { name: 'front' }] },
      { Front: value, front: value }
    );

    expect(result).toEqual({
      ok: false,
      message:
        'The example card text is too long to export. Shorten it and try again.',
    });
  });

  it('accepts distinct field names whose example text fits once expanded', () => {
    const result = checkExportBounds(
      { tmpls: oneCardType, flds: [{ name: 'Front' }, { name: 'Back' }] },
      { Front: 'question', Back: 'answer' }
    );

    expect(result).toEqual({ ok: true });
  });

  it('ignores prototype keys when sizing the example text', () => {
    const result = checkExportBounds(
      {
        tmpls: oneCardType,
        flds: [{ name: 'toString' }, { name: 'constructor' }],
      },
      {}
    );

    expect(result).toEqual({ ok: true });
  });
});
