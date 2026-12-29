import knex, { Knex } from 'knex';
import { CheckRoomForNewJobUseCase } from './CheckRoomForNewJobUseCase';
import JobRepository from '../../data_layer/JobRepository';

describe('CheckRoomForNewJobUseCase', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('status').notNullable();
      t.unique(['object_id', 'owner']);
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  const seed = (rows: { owner: string; object_id: string; status: string }[]) =>
    db('jobs').insert(rows);

  const hasRoom = (owner: string, objectId: string, maxJobs: number) =>
    new CheckRoomForNewJobUseCase(new JobRepository(db)).execute({
      owner,
      objectId,
      maxJobs,
    });

  it.each([
    { statuses: [], maxJobs: 1, expected: true },
    { statuses: ['started'], maxJobs: 1, expected: false },
    { statuses: ['step1'], maxJobs: 1, expected: false },
    {
      statuses: ['done', 'failed', 'cancelled', 'interrupted'],
      maxJobs: 1,
      expected: true,
    },
    { statuses: ['started', 'queued'], maxJobs: Infinity, expected: true },
  ])(
    'other jobs $statuses leave room under $maxJobs: $expected',
    async ({ statuses, maxJobs, expected }) => {
      if (statuses.length > 0) {
        await seed(
          statuses.map((status, index) => ({
            owner: '1',
            object_id: `other-${index}`,
            status,
          }))
        );
      }

      await expect(hasRoom('1', 'next', maxJobs)).resolves.toBe(expected);
    }
  );

  it('does not count the page being converted', async () => {
    await seed([{ owner: '1', object_id: 'next', status: 'started' }]);

    await expect(hasRoom('1', 'next', 1)).resolves.toBe(true);
  });

  it("does not count another owner's active jobs", async () => {
    await seed([{ owner: '2', object_id: 'other', status: 'started' }]);

    await expect(hasRoom('1', 'next', 1)).resolves.toBe(true);
  });
});
