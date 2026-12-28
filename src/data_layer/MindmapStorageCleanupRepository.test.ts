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

describe('MindmapStorageCleanupRepository — generated SQL', () => {
  it('lists pending rows with the fewest attempts first, then oldest', async () => {
    const queries: string[] = [];
    const database = recordingDatabase(queries);

    await new MindmapStorageCleanupRepository(database).listPending(500);
    await database.destroy();

    expect(queries).toEqual([
      'select "mindmap_id", "user_id" from "mindmap_storage_cleanups" order by "attempts" asc, "id" asc limit $1',
    ]);
  });

  it('records a failed attempt by incrementing the attempts column', async () => {
    const queries: string[] = [];
    const database = recordingDatabase(queries);

    await new MindmapStorageCleanupRepository(database).recordFailedAttempt(
      '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b' as MindmapsId,
      new Date('2026-12-28T00:00:00.000Z')
    );
    await database.destroy();

    expect(queries).toEqual([
      'update "mindmap_storage_cleanups" set "attempts" = "attempts" + 1, "last_attempt_at" = $1 where "mindmap_id" = $2',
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

      const pending = await repo.listPending(10_000);
      const ours = pending
        .filter((entry) => entry.userId === userId)
        .map((entry) => entry.mindmapId);

      expect(ours).toEqual([fresh, stuck]);
    });
  }
);
