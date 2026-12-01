import { strToU8, zipSync } from 'fflate';
import { buildLegacyApkg } from '../../test/fixtures/apkg/buildLegacyCollection';
import { buildModernCollection } from '../../test/fixtures/apkg/buildModernCollection';
import { InvalidApkgError } from '../../services/ApkgPreviewService/extractApkg';
import ExportApkgToCsvUseCase from './ExportApkgToCsvUseCase';

function csvText(csv: Buffer): string {
  return csv.subarray(3).toString('utf8');
}

describe('ExportApkgToCsvUseCase on a real deck file', () => {
  it('exports the note text of a legacy deck whose note type lists no name, fields or templates', async () => {
    const apkg = buildLegacyApkg({ '1': { id: 1, type: 0 } });

    const result = await new ExportApkgToCsvUseCase().execute(apkg, null);

    expect(csvText(result.csv)).toBe(
      'Model,Field 1,Field 2,Tags\r\n,hello,world,\r\n'
    );
  });

  it('refuses a deck over the note limit before reading its notes', async () => {
    const unreadableNotes = buildLegacyApkg(undefined, { fields: null });

    await expect(
      new ExportApkgToCsvUseCase().execute(unreadableNotes, 0)
    ).rejects.toMatchObject({
      name: 'CardLimitExceededError',
      noteCount: 1,
      noteLimit: 0,
    });
  });

  it('exports a deck at the note limit of a free account', async () => {
    const result = await new ExportApkgToCsvUseCase().execute(
      buildLegacyApkg(),
      1
    );

    expect(csvText(result.csv)).toBe(
      'Model,Front,Back,Tags\r\nBasic,hello,world,\r\n'
    );
  });

  it('refuses a deck whose note types cannot be read', async () => {
    const apkg = buildLegacyApkg({ '1': { id: 1, flds: 'Front' } });

    await expect(
      new ExportApkgToCsvUseCase().execute(apkg, null)
    ).rejects.toBeInstanceOf(InvalidApkgError);
  });

  it('exports a legacy deck with named fields under those names', async () => {
    const result = await new ExportApkgToCsvUseCase().execute(
      buildLegacyApkg(),
      null
    );

    expect(csvText(result.csv)).toBe(
      'Model,Front,Back,Tags\r\nBasic,hello,world,\r\n'
    );
  });

  it('names the columns by position for a new-format deck with no field names', async () => {
    const collection = buildModernCollection({
      noteType: {
        id: 1,
        name: 'Basic',
        kind: 0,
        css: '',
        fields: [],
        templates: [{ name: 'Card 1', qfmt: '', afmt: '' }],
      },
      deck: { id: 2, name: 'Demo' },
      note: { id: 10, fields: ['hello', 'world'] },
      cards: [{ id: 100, ord: 0 }],
    });
    const apkg = Buffer.from(
      zipSync({
        'collection.anki21': new Uint8Array(collection),
        media: strToU8('{}'),
      })
    );

    const result = await new ExportApkgToCsvUseCase().execute(apkg, null);

    expect(csvText(result.csv)).toBe(
      'Model,Field 1,Field 2,Tags\r\nBasic,hello,world,\r\n'
    );
  });
});
