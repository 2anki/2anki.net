import { vi } from 'vitest';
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
    t.timestamp('started_at');
    t.string('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  return db;
}

function importJob(objectId: string, jobRowId: number | null = null) {
  return {
    objectId,
    jobRowId,
    owner: '1',
    statusAtShutdown: 'failed' as const,
    reasonAtShutdown: RESTARTED_DURING_IMPORT_REASON,
  };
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
    vi.restoreAllMocks();
    resetInProcessJobsForTesting();
    await db.destroy();
  });

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  it('fails a job whose run is still going, with the restart reason', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    void runInProcessJob(importJob('job-1'), () => new Promise(() => {}));

    expect(await failInProcessJobs(repo)).toBe(1);
    expect(await rowOf('job-1')).toMatchObject({
      status: 'failed',
      job_reason_failure: RESTARTED_DURING_IMPORT_REASON,
    });
  });

  it('forgets a job once its run rejects', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await expect(
      runInProcessJob(importJob('job-1'), () =>
        Promise.reject(new Error('boom'))
      )
    ).rejects.toThrow(Error);

    expect(await failInProcessJobs(repo)).toBe(0);
    expect((await rowOf('job-1')).status).toBe('started');
  });

  it('does not count a job whose row already reads done', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await repo.updateJobStatus('job-1', '1', 'done', '');
    void runInProcessJob(importJob('job-1'), () => new Promise(() => {}));

    expect(await failInProcessJobs(repo)).toBe(0);
    expect((await rowOf('job-1')).status).toBe('done');
  });

  it('forgets a job once its run resolves', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await runInProcessJob(importJob('job-1'), () => Promise.resolve());

    expect(await failInProcessJobs(repo)).toBe(0);
    expect((await rowOf('job-1')).status).toBe('started');
  });

  it('marks a job registered as interrupted with its own reason', async () => {
    await repo.create('job-1', '1', 'Deck', 'claude');
    void runInProcessJob(
      {
        objectId: 'job-1',
        jobRowId: null,
        owner: '1',
        statusAtShutdown: 'interrupted',
        reasonAtShutdown: 'restart it',
      },
      () => new Promise(() => {})
    );

    expect(await failInProcessJobs(repo)).toBe(1);
    expect(await rowOf('job-1')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: 'restart it',
    });
  });

  it('ends the other jobs when one write fails', async () => {
    await repo.create('job-1', '1', 'Deck', 'apkg_import');
    await repo.create('job-2', '1', 'Deck', 'apkg_import');
    void runInProcessJob(importJob('job-1'), () => new Promise(() => {}));
    void runInProcessJob(importJob('job-2'), () => new Promise(() => {}));
    const realUpdate = repo.updateJobStatus.bind(repo);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(repo, 'updateJobStatus').mockImplementation((id, ...rest) =>
      id === 'job-1'
        ? Promise.reject(new Error('connection lost'))
        : realUpdate(id, ...rest)
    );

    expect(await failInProcessJobs(repo)).toBe(1);
    expect((await rowOf('job-2')).status).toBe('failed');
  });

  it('logs a failed shutdown write with the job number and without the workspace id', async () => {
    const workspaceId = '3f2b8c1e-9d4a-4e6f-8b7c-1a2d3e4f5a6b';
    const created = await repo.create(workspaceId, '1', 'Deck', 'upload');
    void runInProcessJob(
      importJob(workspaceId, created?.id ?? null),
      () => new Promise(() => {})
    );
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(repo, 'updateJobStatus').mockRejectedValue(
      new Error(`update failed for /tmp/workspaces/${workspaceId}`)
    );

    expect(await failInProcessJobs(repo)).toBe(0);
    expect(errorLog).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errorLog.mock.calls, (_key, value) =>
      value instanceof Error
        ? { message: value.message, stack: value.stack }
        : value
    );
    expect(logged).not.toContain(workspaceId);
    expect(errorLog).toHaveBeenCalledWith(
      '[shutdown] Could not end an in-process job',
      expect.objectContaining({ job: created?.id })
    );
    expect(created?.id).toEqual(expect.any(Number));
  });
});
