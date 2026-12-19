import knex, { Knex } from 'knex';
import { CheckJobLimitUseCase } from './CheckJobLimitUseCase';
import JobRepository from '../../data_layer/JobRepository';

async function makeDb(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('jobs', (t) => {
    t.increments('id');
    t.string('owner').notNullable();
    t.string('object_id').notNullable();
    t.string('title');
    t.string('type');
    t.string('status').notNullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_edited_time');
    t.string('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  await db.schema.createTable('uploads', (t) => {
    t.increments('id');
    t.integer('owner').notNullable();
    t.string('key').notNullable();
    t.string('object_id');
  });
  return db;
}

describe('CheckJobLimitUseCase', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  const seedJobs = (owner: string, statuses: string[]) =>
    statuses.length === 0
      ? Promise.resolve()
      : db('jobs').insert(
          statuses.map((status, index) => ({
            owner,
            object_id: `${owner}-page-${index}`,
            status,
          }))
        );

  const withinLimit = (owner: string, maxJobs: number) =>
    new CheckJobLimitUseCase(new JobRepository(db)).execute({
      owner,
      maxJobs,
    });

  it.each([
    { statuses: [], maxJobs: 0, expected: true },
    { statuses: ['started'], maxJobs: 0, expected: false },
    { statuses: ['started', 'done', 'failed'], maxJobs: 1, expected: true },
    { statuses: ['started', 'step1'], maxJobs: 1, expected: false },
    {
      statuses: ['done', 'failed', 'cancelled', 'interrupted'],
      maxJobs: 1,
      expected: true,
    },
    {
      statuses: ['started', 'step2_extracting', 'queued'],
      maxJobs: Infinity,
      expected: true,
    },
  ])(
    'jobs $statuses within $maxJobs is $expected',
    async ({ statuses, maxJobs, expected }) => {
      await seedJobs('1', statuses);

      await expect(withinLimit('1', maxJobs)).resolves.toBe(expected);
    }
  );

  it("does not count another owner's active jobs", async () => {
    await seedJobs('1', ['started']);
    await seedJobs('2', ['started', 'step1', 'started']);

    await expect(withinLimit('1', 1)).resolves.toBe(true);
  });

  it('counts a job with several uploads once', async () => {
    await seedJobs('1', ['started']);
    await db('uploads').insert([
      { owner: 1, key: 'a-1.apkg', object_id: '1-page-0' },
      { owner: 1, key: 'a-2.apkg', object_id: '1-page-0' },
      { owner: 1, key: 'a-3.apkg', object_id: '1-page-0' },
    ]);

    await expect(withinLimit('1', 1)).resolves.toBe(true);
  });
});
