import knex, { Knex } from 'knex';
import JobRepository from './JobRepository';

describe('JobRepository.updateJobStatus failed write', () => {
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
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('last_edited_time');
      t.string('job_reason_failure');
      t.integer('card_count');
      t.text('conversion_report');
      t.unique(['object_id', 'owner']);
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns undefined and keeps a done job done when a failed write arrives', async () => {
    await db('jobs').insert({
      owner: '1',
      object_id: 'page-a',
      status: 'done',
      title: 'Deck',
      type: 'page',
    });
    const repo = new JobRepository(db);

    const updated = await repo.updateJobStatus('page-a', '1', 'failed', 'boom');

    expect(updated).toBeUndefined();
    const row = await db('jobs').where({ object_id: 'page-a' }).first();
    expect(row.status).toBe('done');
  });

  it('returns the row when a failed write changes a started job', async () => {
    await db('jobs').insert({
      owner: '1',
      object_id: 'page-a',
      status: 'started',
      title: 'Deck',
      type: 'page',
    });
    const repo = new JobRepository(db);

    const updated = await repo.updateJobStatus('page-a', '1', 'failed', 'boom');

    expect(updated).toMatchObject({ object_id: 'page-a', status: 'failed' });
  });
});
