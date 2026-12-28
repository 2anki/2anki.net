import Knex from 'knex';
import { randomUUID } from 'node:crypto';
import KnexConfig from '../KnexConfig';
import {
  MINDMAP_STORAGE_CLEANUPS_TABLE,
  MindmapStorageCleanupRepository,
} from './MindmapStorageCleanupRepository';
import { MindmapsId } from './public/Mindmaps';
import { UsersId } from './public/Users';

const SAMPLE_HASH = 'bcrypt-test-fixture';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

function recordingDatabase(queries: string[]) {
  const database = Knex({ client: 'pg' });
  Object.assign(database.client, {
    acquireConnection: async () => ({}),
    releaseConnection: async () => undefined,
    _query: async (
      _connection: unknown,
      query: { sql: string; method: string }
    ) => {
      queries.push(query.sql);
      return {
        ...query,
        response: {
          command: query.method.toUpperCase(),
          rows: [],
          rowCount: 0,
        },
      };
    },
  });
  return database;
}

const MAP = '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b' as MindmapsId;
const AT = new Date('2026-12-28T00:00:00.000Z');

describe('MindmapStorageCleanupRepository — generated SQL', () => {
  async function recordSql(
    run: (repo: MindmapStorageCleanupRepository) => Promise<unknown>
  ) {
    const queries: string[] = [];
    const database = recordingDatabase(queries);
    await run(new MindmapStorageCleanupRepository(database));
    await database.destroy();
    return queries;
  }

  it('lists whole maps first, then a capped share of single images per account', async () => {
    const queries = await recordSql((repo) =>
      repo.listPending({
        limit: 500,
        maxAttempts: 10,
        removedBefore: AT,
        imagesPerAccount: 50,
      })
    );

    expect(queries).toEqual([
      'select "mindmap_id", "user_id", "object_key" from (select "mindmap_id", "user_id", "object_key", "attempts", "id", row_number() over (partition by "user_id", "object_key" is null order by "attempts" asc, "id" asc) as "account_rank" from "mindmap_storage_cleanups" where "attempts" < $1 and ("object_key" is null or "created_at" <= $2)) as "ranked" where ("object_key" is null or "account_rank" <= $3) order by "object_key" is not null, "attempts" asc, "id" asc limit $4',
    ]);
  });

  it('records a failed whole-map attempt on the whole-map row only', async () => {
    const queries = await recordSql((repo) =>
      repo.recordFailedAttempt(MAP, AT)
    );

    expect(queries).toEqual([
      'update "mindmap_storage_cleanups" set "attempts" = "attempts" + 1, "last_attempt_at" = $1 where "mindmap_id" = $2 and "object_key" is null returning "attempts"',
    ]);
  });

  it('records a failed single-image attempt on that image row', async () => {
    const queries = await recordSql((repo) =>
      repo.recordFailedObjectAttempt(`mindmaps/1/${MAP}/a.png`, AT)
    );

    expect(queries).toEqual([
      'update "mindmap_storage_cleanups" set "attempts" = "attempts" + 1, "last_attempt_at" = $1 where "object_key" = $2 returning "attempts"',
    ]);
  });

  it('looks for the image anywhere in any stored mind map', async () => {
    const queries = await recordSql((repo) =>
      repo.isObjectReferenced(`mindmaps/1/${MAP}/a.png`)
    );

    expect(queries).toEqual([
      'select 1 as referenced from "mindmaps" where strpos("data"::text, $1) > 0 limit $2',
    ]);
  });
});

(RUN_INTEGRATION ? describe : describe.skip)(
  'MindmapStorageCleanupRepository — integration',
  () => {
    const db = Knex(KnexConfig);
    let userId: UsersId;

    beforeEach(async () => {
      const rows = await db('users')
        .insert({
          name: 'mindmap-cleanup-test-user',
          email: `mindmap-cleanup-test-${Date.now()}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      userId = rows[0].id as UsersId;
    });

    afterEach(async () => {
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({ user_id: userId }).del();
      await db('users').where({ id: userId }).del();
    });

    afterAll(() => db.destroy());

    const OPEN_QUERY = {
      limit: 10_000,
      maxAttempts: 10,
      removedBefore: new Date('2100-01-01T00:00:00.000Z'),
      imagesPerAccount: 10_000,
    };

    function imageRow(mindmapId: MindmapsId, file: string) {
      return {
        mindmap_id: mindmapId,
        user_id: userId,
        object_key: `mindmaps/${userId}/${mindmapId}/${file}`,
        created_at: new Date('2026-01-01T00:00:00.000Z'),
      };
    }

    async function pendingFor(
      repo: MindmapStorageCleanupRepository,
      query = OPEN_QUERY
    ) {
      const pending = await repo.listPending(query);
      return pending.filter((entry) => entry.userId === userId);
    }

    it('lists a newer row with no attempts before an older row that keeps failing', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const stuck = randomUUID() as MindmapsId;
      const fresh = randomUUID() as MindmapsId;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: stuck,
        user_id: userId,
      });
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: fresh,
        user_id: userId,
      });
      await repo.recordFailedAttempt(stuck, new Date());

      const ours = (await pendingFor(repo)).map((entry) => entry.mindmapId);

      expect(ours).toEqual([fresh, stuck]);
    });

    it('lists a whole map before older single images', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const edited = randomUUID() as MindmapsId;
      const deleted = randomUUID() as MindmapsId;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert(
        imageRow(edited, 'a.png')
      );
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: deleted,
        user_id: userId,
      });

      const ours = (await pendingFor(repo)).map((entry) => entry.objectKey);

      expect(ours).toEqual([null, `mindmaps/${userId}/${edited}/a.png`]);
    });

    it('lists at most the per-account share of single images, and every whole map', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const edited = randomUUID() as MindmapsId;
      const deleted = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ] as MindmapsId[];
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert(
        ['a.png', 'b.png', 'c.png', 'd.png'].map((file) =>
          imageRow(edited, file)
        )
      );
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert(
        deleted.map((mindmapId) => ({ mindmap_id: mindmapId, user_id: userId }))
      );

      const ours = await pendingFor(repo, {
        ...OPEN_QUERY,
        imagesPerAccount: 2,
      });

      expect(ours.map((entry) => entry.objectKey)).toEqual([
        null,
        null,
        null,
        `mindmaps/${userId}/${edited}/a.png`,
        `mindmaps/${userId}/${edited}/b.png`,
      ]);
    });

    it('stops listing a row once it has used every attempt', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const mindmapId = randomUUID() as MindmapsId;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: mindmapId,
        user_id: userId,
      });

      const counts = [
        await repo.recordFailedAttempt(mindmapId, new Date()),
        await repo.recordFailedAttempt(mindmapId, new Date()),
      ];

      expect(counts).toEqual([1, 2]);
      expect(await pendingFor(repo, { ...OPEN_QUERY, maxAttempts: 3 })).toEqual(
        [{ mindmapId, userId, objectKey: null }]
      );
      expect(await pendingFor(repo, { ...OPEN_QUERY, maxAttempts: 2 })).toEqual(
        []
      );
      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
          mindmap_id: mindmapId,
        })
      ).toHaveLength(1);
    });

    it('lists a removed image only once it was removed before the cutoff', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const mindmapId = randomUUID() as MindmapsId;
      const objectKey = `mindmaps/${userId}/${mindmapId}/a.png`;
      const removedAt = new Date('2026-12-20T00:00:00.000Z');
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert({
        mindmap_id: mindmapId,
        user_id: userId,
        object_key: objectKey,
        created_at: removedAt,
      });

      const before = await pendingFor(repo, {
        ...OPEN_QUERY,
        removedBefore: new Date('2026-12-19T00:00:00.000Z'),
      });
      const after = await pendingFor(repo, {
        ...OPEN_QUERY,
        removedBefore: new Date('2026-12-21T00:00:00.000Z'),
      });

      expect(before).toEqual([]);
      expect(after).toEqual([{ mindmapId, userId, objectKey }]);
    });

    it('records and completes a single image without touching the whole-map row', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const mindmapId = randomUUID() as MindmapsId;
      const objectKey = `mindmaps/${userId}/${mindmapId}/a.png`;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert([
        { mindmap_id: mindmapId, user_id: userId, object_key: objectKey },
        { mindmap_id: mindmapId, user_id: userId },
      ]);

      await expect(
        repo.recordFailedObjectAttempt(objectKey, new Date())
      ).resolves.toBe(1);
      await repo.completeObject(objectKey);

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE)
          .where({ mindmap_id: mindmapId })
          .select('object_key', 'attempts')
      ).toEqual([{ object_key: null, attempts: 0 }]);
    });

    it('completing a whole map clears its queued single images too', async () => {
      const repo = new MindmapStorageCleanupRepository(db);
      const mindmapId = randomUUID() as MindmapsId;
      await db(MINDMAP_STORAGE_CLEANUPS_TABLE).insert([
        {
          mindmap_id: mindmapId,
          user_id: userId,
          object_key: `mindmaps/${userId}/${mindmapId}/a.png`,
        },
        { mindmap_id: mindmapId, user_id: userId },
      ]);

      await repo.complete(mindmapId);

      expect(
        await db(MINDMAP_STORAGE_CLEANUPS_TABLE).where({
          mindmap_id: mindmapId,
        })
      ).toEqual([]);
    });

    describe('isObjectReferenced', () => {
      let otherUserId: UsersId;

      beforeEach(async () => {
        const rows = await db('users')
          .insert({
            name: 'mindmap-cleanup-other-user',
            email: `mindmap-cleanup-other-${Date.now()}@example.com`,
            password: SAMPLE_HASH,
          })
          .returning('id');
        otherUserId = rows[0].id as UsersId;
      });

      afterEach(async () => {
        await db('mindmaps').whereIn('user_id', [userId, otherUserId]).del();
        await db('users').where({ id: otherUserId }).del();
      });

      async function storeMap(ownerId: UsersId, url: string) {
        await db('mindmaps').insert({
          user_id: ownerId,
          title: 'Reference',
          data: {
            nodes: [
              { id: 'n', label: 'n', image: { url, width: 1, height: 1 } },
            ],
            edges: [],
          },
        });
      }

      const key = () => `mindmaps/${userId}/${randomUUID()}/a_b.png`;

      it('is false when no stored map mentions the image', async () => {
        const repo = new MindmapStorageCleanupRepository(db);
        await storeMap(userId, key());

        await expect(repo.isObjectReferenced(key())).resolves.toBe(false);
      });

      it.each([
        ['a map of the same user', (k: string) => k, 'same'],
        ['a map of another user', (k: string) => k, 'other'],
        [
          'a full image link in a map',
          (k: string) => `https://cdn.example.com/${k}?sig=1`,
          'same',
        ],
      ])('is true when %s mentions the image', async (_label, toUrl, who) => {
        const repo = new MindmapStorageCleanupRepository(db);
        const objectKey = key();
        await storeMap(who === 'same' ? userId : otherUserId, toUrl(objectKey));

        await expect(repo.isObjectReferenced(objectKey)).resolves.toBe(true);
      });
    });
  }
);
