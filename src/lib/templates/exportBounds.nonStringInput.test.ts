import { unzipSync } from 'fflate';
import initSqlJs from 'sql.js';
import { checkExportBounds } from './exportBounds';
import { exportNoteTypeToApkg } from './exportNoteTypeToApkg';
import { listEditorStarters } from '../../services/starters';

const oneCardType = [{ qfmt: '{{Front}}', afmt: '{{Front}}' }];
const refused = {
  ok: false,
  message:
    'Every field needs a text name and plain text examples. Fix the note type and try again.',
};

describe('checkExportBounds with values that are not text', () => {
  it('refuses an example value that is a list of objects, which would grow when joined', () => {
    const previewData = {
      Front: Array.from({ length: 50_000 }, () => ({})),
    };

    expect(
      checkExportBounds(
        { tmpls: oneCardType, flds: [{ name: 'Front' }] },
        previewData
      )
    ).toEqual(refused);
  });

  it('refuses a field whose name is a list, which the exporter would read as text', () => {
    expect(
      checkExportBounds(
        { tmpls: oneCardType, flds: [{ name: 'Front' }, { name: ['Front'] }] },
        { Front: 'x' }
      )
    ).toEqual(refused);
  });

  it('accepts every editor starter with its example text', () => {
    for (const { noteType, previewData } of listEditorStarters()) {
      expect(checkExportBounds(noteType, previewData)).toEqual({ ok: true });
    }
  });
});

describe('exportNoteTypeToApkg with prototype field names', () => {
  it('builds the deck without reading inherited members for a field named constructor', async () => {
    const { noteType } = listEditorStarters()[0];
    const withConstructor = {
      ...noteType,
      flds: [
        ...noteType.flds,
        { ...noteType.flds[0], name: 'constructor', ord: noteType.flds.length },
      ],
    };

    const apkg = await exportNoteTypeToApkg(withConstructor, {
      [noteType.flds[0].name]: 'question',
    });

    const SQL = await initSqlJs();
    const db = new SQL.Database(
      unzipSync(new Uint8Array(apkg))['collection.anki2']
    );
    const fields = String(db.exec('SELECT flds FROM notes')[0].values[0][0]);
    db.close();

    const values = fields.split('\u001f');
    expect(values[values.length - 1]).toBe('');
  });
});
