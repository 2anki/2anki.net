import knex, { Knex } from 'knex';

import JobRepository from '../../data_layer/JobRepository';
import {
  RESTARTED_DURING_IMPORT_REASON,
  failInProcessJobs,
  resetInProcessJobsForTesting,
  runInProcessJob,
} from './inProcessJobs';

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
    t.string('status');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_edited_time');
    t.string('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  return db;
}

describe('inProcessJobs', () => {
  let db: Knex;
  let repo: JobRepository;

  beforeEach(async () => {
    resetInProcessJobsForTesting();
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    resetInProcessJobsForTesting();
    await db.destroy();
  });

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  it('fails a job whose run is still going, with the restart reason', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    void runInProcessJob(
      { objectId: 'job-1', owner: '1' },
      () => new Promise(() => {})
    );

    expect(await failInProcessJobs(repo)).toBe(1);
    expect(await rowOf('job-1')).toMatchObject({
      status: 'failed',
      job_reason_failure: RESTARTED_DURING_IMPORT_REASON,
    });
  });

  it('forgets a job once its run rejects', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await expect(
      runInProcessJob({ objectId: 'job-1', owner: '1' }, () =>
        Promise.reject(new Error('boom'))
      )
    ).rejects.toThrow(Error);

    expect(await failInProcessJobs(repo)).toBe(0);
    expect((await rowOf('job-1')).status).toBe('started');
  });

  it('does not count a job whose row already reads done', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await repo.updateJobStatus('job-1', '1', 'done', '');
    void runInProcessJob(
      { objectId: 'job-1', owner: '1' },
      () => new Promise(() => {})
    );

    expect(await failInProcessJobs(repo)).toBe(0);
    expect((await rowOf('job-1')).status).toBe('done');
  });
});
