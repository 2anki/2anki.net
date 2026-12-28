import { getDatabase } from '.';
import {
  GoogleDriveFile,
  GoogleDriveRepository,
} from './GoogleDriveRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const STRING_TOO_LONG_FOR_COLUMN = '22001';
const COLUMN_WIDTH = 255;
const GRINNING = '\u{1F600}';

(RUN_INTEGRATION ? describe : describe.skip)(
  'GoogleDriveRepository.saveFiles against the migrated google_drive_uploads column widths (integration)',
  () => {
    const db = getDatabase();
    const owner = 2_000_000_000 + (process.pid % 100_000_000);
    const repository = new GoogleDriveRepository(db);

    function pickWithId(id: string): GoogleDriveFile {
      return {
        id,
        name: 'lecture.pdf',
        mimeType: 'application/pdf',
        iconUrl: '',
        url: '',
        sizeBytes: 1024,
        embedUrl: '',
        description: '',
        driveSuccess: true,
        isShared: false,
        lastEditedUtc: 0,
        rotation: 0,
        rotationDegree: 0,
        serviceId: '',
        type: 'document',
      };
    }

    afterEach(async () => {
      await db('google_drive_uploads').where({ owner }).del();
    });

    afterAll(() => db.destroy());

    it('saves a 255-character id, the cap the Drive upload handler allows', async () => {
      const id = 'a'.repeat(255);

      await repository.saveFiles([pickWithId(id)], owner);

      const rows = await db('google_drive_uploads')
        .where({ owner })
        .select('id');
      expect(rows).toEqual([{ id }]);
    });

    it('refuses a 256-character id, one past the column width', async () => {
      await expect(
        repository.saveFiles([pickWithId('b'.repeat(256))], owner)
      ).rejects.toMatchObject({ code: STRING_TOO_LONG_FOR_COLUMN });
    });

    async function savedColumn(column: string) {
      return db('google_drive_uploads').where({ owner }).select(column);
    }

    it('saves a 300-character name cut to the column width with its extension', async () => {
      await repository.saveFiles(
        [{ ...pickWithId('long-name'), name: 'a'.repeat(300) + '.pdf' }],
        owner
      );

      expect(await savedColumn('name')).toEqual([
        { name: 'a'.repeat(251) + '.pdf' },
      ]);
    });

    it('saves a name whose emoji straddles the cut without splitting it', async () => {
      await repository.saveFiles(
        [
          {
            ...pickWithId('emoji-name'),
            name: 'a'.repeat(250) + GRINNING + GRINNING + 'tail.pdf',
          },
        ],
        owner
      );

      expect(await savedColumn('name')).toEqual([
        { name: 'a'.repeat(250) + GRINNING + '.pdf' },
      ]);
    });

    it('saves a 300-character url cut to the column width', async () => {
      const url = 'https://drive.google.com/file/d/' + 'u'.repeat(300);

      await repository.saveFiles([{ ...pickWithId('long-url'), url }], owner);

      expect(await savedColumn('url')).toEqual([
        { url: url.slice(0, COLUMN_WIDTH) },
      ]);
    });

    it.each([
      'description',
      'embedUrl',
      'iconUrl',
      'mimeType',
      'serviceId',
      'type',
    ] as const)(
      'saves a 300-character %s cut to the column width',
      async (column) => {
        await repository.saveFiles(
          [{ ...pickWithId(`long-${column}`), [column]: 'x'.repeat(300) }],
          owner
        );

        expect(await savedColumn(column)).toEqual([
          { [column]: 'x'.repeat(COLUMN_WIDTH) },
        ]);
      }
    );

    it('updates a picked-again file with a 300-character name cut to the column width', async () => {
      await repository.saveFiles([pickWithId('picked-again')], owner);

      await repository.saveFiles(
        [{ ...pickWithId('picked-again'), name: 'c'.repeat(300) + '.docx' }],
        owner
      );

      expect(await savedColumn('name')).toEqual([
        { name: 'c'.repeat(250) + '.docx' },
      ]);
    });
  }
);
