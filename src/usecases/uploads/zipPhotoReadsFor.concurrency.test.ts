import Knex from 'knex';
import KnexConfig from '../../KnexConfig';
import {
  ZIP_PHOTO_READ_RESERVED,
  createZipPhotoReadReservations,
} from '../../data_layer/createZipPhotoReadReservations';
import { zipPhotoReadsFor } from './zipPhotoReadsFor';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const SAMPLE_HASH = 'hashed-pw';
const NOW = () => new Date('2000-01-15T12:00:00.000Z');

(RUN_INTEGRATION ? describe : describe.skip)(
  'zipPhotoReadsFor under concurrency (integration)',
  () => {
    const db = Knex(KnexConfig);
    const store = () => createZipPhotoReadReservations(db);
    let owner: { userId: number; anonymousPassId: null };

    beforeAll(async () => {
      const [row] = await db('users')
        .insert({
          name: 'zip-photo-read-lock-test',
          email: `zip-photo-read-lock-${process.pid}-${Date.now()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      owner = { userId: row.id, anonymousPassId: null };
    });

    afterEach(async () => {
      await db('events').where('user_id', owner.userId).del();
    });

    afterAll(async () => {
      await db('users').where('id', owner.userId).del();
      await db.destroy();
    });

    async function reserveEarlierReads(count: number) {
      const rows = Array.from({ length: count }, () => ({
        name: ZIP_PHOTO_READ_RESERVED,
        user_id: owner.userId,
        props: { surface: 'zip_image_quiz', server_marker: true },
      }));
      await db.batchInsert('events', rows, 500);
    }

    async function reservedThisMonth(): Promise<number> {
      const row = await db('events')
        .where({ user_id: owner.userId, name: ZIP_PHOTO_READ_RESERVED })
        .count('* as count')
        .first();
      return Number(row?.count);
    }

    it('lets two uploads read at the same time take only the reads left this month', async () => {
      await reserveEarlierReads(1998);
      const uploads = [1, 2].map(() => zipPhotoReadsFor(owner, NOW, store));

      const taken = await Promise.all(
        [...uploads, ...uploads, ...uploads].map((reads) => reads.take())
      );

      expect(taken.filter((read) => read != null)).toHaveLength(2);
      expect(await reservedThisMonth()).toBe(2000);
    });

    it('gives a read back to the month when the photo was not read', async () => {
      await reserveEarlierReads(1999);

      const first = await zipPhotoReadsFor(owner, NOW, store).take();
      await first?.giveBack();
      const second = await zipPhotoReadsFor(owner, NOW, store).take();

      expect(second).not.toBeNull();
      expect(await reservedThisMonth()).toBe(2000);
    });
  }
);
