import { getDatabase } from '.';
import {
  GoogleDriveFile,
  GoogleDriveRepository,
} from './GoogleDriveRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const STRING_TOO_LONG_FOR_COLUMN = '22001';

(RUN_INTEGRATION ? describe : describe.skip)(
  'GoogleDriveRepository.saveFiles against the migrated google_drive_uploads.id column (integration)',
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
  }
);
