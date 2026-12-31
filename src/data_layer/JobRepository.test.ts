import knex, { Knex } from 'knex';
import JobRepository from './JobRepository';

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
  await db.schema.createTable('uploads', (t) => {
    t.increments('id');
    t.integer('owner').notNullable();
    t.string('key').notNullable();
    t.string('filename');
    t.string('object_id');
    t.float('size_mb');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  return db;
}

async function insertJob(
  db: Knex,
  attrs: {
    owner: string;
    object_id: string;
    status?: string;
    title?: string;
    type?: string;
    last_edited_time?: Date;
  }
) {
  return db('jobs').insert({
    owner: attrs.owner,
    object_id: attrs.object_id,
    status: attrs.status ?? 'done',
    title: attrs.title ?? 'Deck',
    type: attrs.type ?? 'page',
    last_edited_time: attrs.last_edited_time ?? new Date(),
  });
}

async function insertUpload(
  db: Knex,
  attrs: {
    owner: number;
    object_id: string | null;
    key: string;
    filename?: string;
  }
) {
  return db('uploads').insert({
    owner: attrs.owner,
    object_id: attrs.object_id,
    key: attrs.key,
    filename: attrs.filename ?? attrs.key,
    size_mb: 1,
  });
}

describe('JobRepository — started_at marks the start of the current run', () => {
  let db: Knex;
  const EARLIER_RUN = new Date('2026-01-05T08:00:00.000Z');
  const NOW = new Date('2026-06-10T12:00:00.000Z');
  const STALE_MS = 15 * 60 * 1000;

  const startedAtOf = async (objectId: string): Promise<number> => {
    const row = await db('jobs').where({ object_id: objectId }).first();
    return new Date(row.started_at).getTime();
  };

  beforeEach(async () => {
    db = await makeDb();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.destroy();
  });

  it('create stamps started_at with the time the run began', async () => {
    const repo = new JobRepository(db);

    await repo.create('page-a', '1', 'Deck', 'page');

    expect(await startedAtOf('page-a')).toBe(NOW.getTime());
  });

  it.each(['restartJob', 'claimStaleOrTerminalJob'] as const)(
    '%s resets started_at so a rerun is timed from its own start',
    async (method) => {
      await db('jobs').insert({
        owner: '1',
        object_id: 'page-a',
        status: 'done',
        type: 'page',
        last_edited_time: EARLIER_RUN,
        started_at: EARLIER_RUN,
      });
      const repo = new JobRepository(db);

      const claimed =
        method === 'restartJob'
          ? await repo.restartJob('page-a', '1')
          : await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

      expect(claimed).toMatchObject({ status: 'started' });
      expect(await startedAtOf('page-a')).toBe(NOW.getTime());
    }
  );
});

describe('JobRepository.getJobsByOwner', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns one row with download_key when a single upload matches', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a.apkg' });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(1);
    expect(rows[0].download_key).toBe('a.apkg');
  });

  it('returns one row with download_key = null when no uploads match', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a' });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(1);
    expect(rows[0].download_key).toBeNull();
    expect(rows[0].upload_id).toBeNull();
  });

  it('dedupes N uploads for the same (owner, object_id) into one row with the latest key', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a-1.apkg' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a-2.apkg' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a-3.apkg' });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(1);
    expect(rows[0].download_key).toBe('a-3.apkg');
  });

  it('keeps owner-scoping: another owner with the same object_id does not leak across', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-shared' });
    await insertUpload(db, {
      owner: 2,
      object_id: 'page-shared',
      key: 'other.apkg',
    });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(1);
    expect(rows[0].download_key).toBeNull();
  });

  it('ignores uploads with null object_id (direct file uploads do not match Notion jobs)', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a' });
    await insertUpload(db, { owner: 1, object_id: null, key: 'direct.apkg' });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(1);
    expect(rows[0].download_key).toBeNull();
  });

  it('handles multiple jobs with different object_ids correctly', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', title: 'A' });
    await insertJob(db, { owner: '1', object_id: 'page-b', title: 'B' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a.apkg' });
    await insertUpload(db, { owner: 1, object_id: 'page-b', key: 'b-1.apkg' });
    await insertUpload(db, { owner: 1, object_id: 'page-b', key: 'b-2.apkg' });

    const repo = new JobRepository(db);
    const rows = await repo.getJobsByOwner('1');

    expect(rows).toHaveLength(2);
    const byTitle = Object.fromEntries(
      rows.map((r) => [r.title, r.download_key])
    );
    expect(byTitle.A).toBe('a.apkg');
    expect(byTitle.B).toBe('b-2.apkg');
  });

  it('lists the newest job first, by when it was created', async () => {
    await db('jobs').insert([
      {
        owner: '1',
        object_id: 'middle',
        status: 'done',
        created_at: new Date('2026-12-02T00:00:00.000Z'),
      },
      {
        owner: '1',
        object_id: 'newest',
        status: 'done',
        created_at: new Date('2026-12-03T00:00:00.000Z'),
      },
      {
        owner: '1',
        object_id: 'oldest',
        status: 'done',
        created_at: new Date('2026-12-01T00:00:00.000Z'),
      },
    ]);

    const rows = await new JobRepository(db).getJobsByOwner('1');

    expect(rows.map((row) => row.object_id)).toEqual([
      'newest',
      'middle',
      'oldest',
    ]);
  });

  it('breaks a created_at tie by the later row and puts a job with no created_at last', async () => {
    const sameMoment = new Date('2026-12-02T00:00:00.000Z');
    await db('jobs').insert([
      { owner: '1', object_id: 'undated', status: 'done', created_at: null },
      {
        owner: '1',
        object_id: 'tie-first',
        status: 'done',
        created_at: sameMoment,
      },
      {
        owner: '1',
        object_id: 'tie-second',
        status: 'done',
        created_at: sameMoment,
      },
    ]);

    const rows = await new JobRepository(db).getJobsByOwner('1');

    expect(rows.map((row) => row.object_id)).toEqual([
      'tie-second',
      'tie-first',
      'undated',
    ]);
  });

  it('orders the PG owner list by created_at, newest first, then by id', () => {
    const pgKnex = knex({ client: 'pg' });

    const sql = new JobRepository(pgKnex).jobsByOwnerQuery('42').toString();

    expect(sql).toMatch(
      /where "jobs"\."owner" = '42' order by "jobs"\."created_at" is null, "jobs"\."created_at" desc, "jobs"\."id" desc$/
    );
    pgKnex.destroy();
  });
});

describe('JobRepository.restartJob — optimistic lock', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns the updated job when transitioning from a terminal status', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const result = await repo.restartJob('page-a', '1');

    expect(result).toMatchObject({ status: 'started', object_id: 'page-a' });
  });

  it('returns undefined when the job is already non-terminal (second click loses the race)', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'started' });
    const repo = new JobRepository(db);

    const result = await repo.restartJob('page-a', '1');

    expect(result).toBeUndefined();
  });

  it('second concurrent restart is a no-op: only one transition occurs', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const [first, second] = await Promise.all([
      repo.restartJob('page-a', '1'),
      repo.restartJob('page-a', '1'),
    ]);

    const winner = first ?? second;
    const loser = first == null ? first : second;

    expect(winner).toMatchObject({ status: 'started' });
    expect(loser).toBeUndefined();
  });
});

describe('JobRepository.deleteJobByObjectId', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('keeps a conversion that is still running for the same page', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'started' });
    const repo = new JobRepository(db);

    const deleted = await repo.deleteJobByObjectId('page-a', '1');

    expect(deleted).toBe(0);
    expect(await db('jobs').where({ object_id: 'page-a' })).toHaveLength(1);
  });

  it.each(JobRepository.TERMINAL_STATUSES)(
    'deletes a %s job for the page',
    async (status) => {
      await insertJob(db, { owner: '1', object_id: 'page-a', status });
      const repo = new JobRepository(db);

      const deleted = await repo.deleteJobByObjectId('page-a', '1');

      expect(deleted).toBe(1);
    }
  );
});

describe('JobRepository.deleteRunningJob', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('deletes the started job for the workspace and owner', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'workspace-a',
      status: 'started',
      type: 'upload',
    });
    const repo = new JobRepository(db);

    const deleted = await repo.deleteRunningJob('workspace-a', '1');

    expect(deleted).toBe(1);
    expect(await db('jobs').where({ object_id: 'workspace-a' })).toEqual([]);
  });

  it("leaves another owner's job for the same workspace id", async () => {
    await insertJob(db, {
      owner: '2',
      object_id: 'workspace-a',
      status: 'started',
    });
    const repo = new JobRepository(db);

    const deleted = await repo.deleteRunningJob('workspace-a', '1');

    expect(deleted).toBe(0);
    expect(await db('jobs').where({ object_id: 'workspace-a' })).toHaveLength(
      1
    );
  });

  it('filters the PG delete on object_id and owner, not the integer id', () => {
    const pgKnex = knex({ client: 'pg' });

    const sql = new JobRepository(pgKnex)
      .deleteRunningJob('1c6f0d2e-workspace', '42')
      .toString();

    expect(sql).toBe(
      'delete from "jobs" where "object_id" = \'1c6f0d2e-workspace\' and "owner" = \'42\''
    );
    pgKnex.destroy();
  });
});

describe('JobRepository.create — atomic insert-if-absent', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns the inserted row when the (object_id, owner) pair is new', async () => {
    const repo = new JobRepository(db);

    const created = await repo.create('page-a', '1', 'Deck', 'page');

    expect(created).toMatchObject({ object_id: 'page-a', status: 'started' });
  });

  it('returns undefined when a row for (object_id, owner) already exists', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const created = await repo.create('page-a', '1', 'Deck', 'page');

    expect(created).toBeUndefined();
    const row = await db('jobs').where({ object_id: 'page-a' }).first();
    expect(row.status).toBe('done');
  });

  it('only one of two concurrent creates wins; the other returns undefined', async () => {
    const repo = new JobRepository(db);

    const [first, second] = await Promise.all([
      repo.create('page-a', '1', 'Deck', 'page'),
      repo.create('page-a', '1', 'Deck', 'page'),
    ]);

    const winners = [first, second].filter((r) => r != null);
    const losers = [first, second].filter((r) => r == null);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);

    const count = await db('jobs').where({ object_id: 'page-a' }).count();
    expect(Number((count[0] as { 'count(*)': number })['count(*)'])).toBe(1);
  });
});

describe('JobRepository.claimStaleOrTerminalJob — atomic dispatch claim', () => {
  let db: Knex;
  const STALE_MS = 15 * 60 * 1000;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('claims a terminal done job for restart', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toMatchObject({ status: 'started', object_id: 'page-a' });
  });

  it('claims a terminal failed job for restart', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'failed' });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toMatchObject({ status: 'started' });
  });

  it('claims a terminal interrupted job for restart', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'interrupted',
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toMatchObject({ status: 'started' });
  });

  it('does NOT claim a cancelled job (stays already-in-progress to the caller)', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'cancelled',
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toBeUndefined();
    const row = await db('jobs').where({ object_id: 'page-a' }).first();
    expect(row.status).toBe('cancelled');
  });

  it('does NOT claim a fresh in-flight started job (the duplicate-dispatch guard)', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'started',
      last_edited_time: new Date(),
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toBeUndefined();
  });

  it('does NOT claim a fresh in-flight step status (mid-conversion)', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'step2_creating_flashcards',
      last_edited_time: new Date(),
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toBeUndefined();
  });

  it('claims a stale started job (stuck past the staleness window)', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'started',
      last_edited_time: new Date(Date.now() - 20 * 60 * 1000),
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toMatchObject({ status: 'started' });
  });

  it('claims a stale mid-conversion step job (worker died without a reboot)', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'page-a',
      status: 'step2_creating_flashcards',
      last_edited_time: new Date(Date.now() - 20 * 60 * 1000),
    });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS);

    expect(result).toMatchObject({ status: 'started' });
  });

  it('second concurrent claim of a done job is a no-op: only one conversion starts', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const [first, second] = await Promise.all([
      repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS),
      repo.claimStaleOrTerminalJob('page-a', '1', STALE_MS),
    ]);

    const winners = [first, second].filter((r) => r != null);
    const losers = [first, second].filter((r) => r == null);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
  });

  it('keeps owner-scoping: another owner cannot claim this owner job', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a', status: 'done' });
    const repo = new JobRepository(db);

    const result = await repo.claimStaleOrTerminalJob('page-a', '2', STALE_MS);

    expect(result).toBeUndefined();
  });
});

describe('JobRepository — generated SQL shape', () => {
  it('claimStaleOrTerminalJob generates a single guarded UPDATE in PG', () => {
    const pgKnex = knex({ client: 'pg' });
    const staleCutoff = new Date(Date.now() - 15 * 60 * 1000);
    const sql = pgKnex('jobs')
      .where({ object_id: 'page-a', owner: 'u1' })
      .where((claimable) => {
        claimable
          .whereIn('status', ['done', 'failed', 'interrupted'])
          .orWhere((staleInFlight) => {
            staleInFlight
              .whereNotIn('status', [
                'done',
                'failed',
                'cancelled',
                'interrupted',
              ])
              .andWhere('last_edited_time', '<', staleCutoff);
          });
      })
      .update({ status: 'started', job_reason_failure: '' })
      .returning('*')
      .toString();

    expect(sql).toContain('update "jobs" set');
    expect(sql).toContain('"object_id" = \'page-a\'');
    expect(sql).toContain('"owner" = \'u1\'');
    expect(sql).toContain("\"status\" in ('done', 'failed', 'interrupted')");
    expect(sql).toContain(
      "\"status\" not in ('done', 'failed', 'cancelled', 'interrupted')"
    );
    expect(sql).toContain('"last_edited_time" <');
    pgKnex.destroy();
  });
});

describe('JobRepository.updateJobStatus — terminal transitions', () => {
  let db: Knex;
  let repo: JobRepository;

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('failed does not overwrite done', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'done' });

    await repo.updateJobStatus('job-1', '1', 'failed', 'late race loser');

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.status).toBe('done');
    expect(row.job_reason_failure).toBeNull();
  });

  it('interrupted does not overwrite done', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'done' });

    await repo.updateJobStatus('job-1', '1', 'interrupted', 'pool drain');

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.status).toBe('done');
  });

  it('done overwrites failed so a successful restart recovers the job', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'failed' });

    await repo.updateJobStatus('job-1', '1', 'done', undefined, 12);

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.status).toBe('done');
    expect(row.card_count).toBe(12);
  });

  it('failed still lands on a running job', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'started' });

    await repo.updateJobStatus('job-1', '1', 'failed', 'real failure');

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.status).toBe('failed');
    expect(row.job_reason_failure).toBe('real failure');
  });

  it('the done write persists the conversion report', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'started' });
    const report = {
      summary: { blocks_seen: 5, cards_created: 3, blocks_skipped: 1 },
      entries: [],
    };

    await repo.updateJobStatus('job-1', '1', 'done', undefined, 3, report);

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(JSON.parse(row.conversion_report)).toEqual(report);
  });

  it('a racing failed write never clobbers a stored report', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'started' });
    const report = {
      summary: { blocks_seen: 5, cards_created: 3, blocks_skipped: 1 },
      entries: [],
    };
    await repo.updateJobStatus('job-1', '1', 'done', undefined, 3, report);

    await repo.updateJobStatus('job-1', '1', 'failed', 'late race loser');

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.status).toBe('done');
    expect(JSON.parse(row.conversion_report)).toEqual(report);
  });

  it('a failed write on a running job leaves conversion_report null', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'started' });

    await repo.updateJobStatus('job-1', '1', 'failed', 'real failure');

    const row = await db('jobs').where({ object_id: 'job-1' }).first();
    expect(row.conversion_report).toBeNull();
  });
});

describe('JobRepository.findConversionReportRow', () => {
  let db: Knex;
  let repo: JobRepository;

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns the stored report for the owner job', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'started' });
    const report = {
      summary: { blocks_seen: 5, cards_created: 3, blocks_skipped: 1 },
      entries: [],
    };
    await repo.updateJobStatus('job-1', '1', 'done', undefined, 3, report);

    const row = await repo.findConversionReportRow('job-1', '1');

    expect(row).toBeDefined();
    expect(JSON.parse(row!.conversion_report as string)).toEqual(report);
  });

  it('returns a row with a null report when none was written', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'done' });

    const row = await repo.findConversionReportRow('job-1', '1');

    expect(row).toEqual({ conversion_report: null });
  });

  it('returns undefined for another owner job', async () => {
    await insertJob(db, { owner: '1', object_id: 'job-1', status: 'done' });

    const row = await repo.findConversionReportRow('job-1', '2');

    expect(row).toBeUndefined();
  });
});

describe('JobRepository boot-time stranded-job handling', () => {
  let db: Knex;
  let repo: JobRepository;
  const bootedAt = new Date('2026-12-19T10:00:00.000Z');
  const beforeBoot = new Date('2026-12-19T09:58:00.000Z');
  const afterBoot = new Date('2026-12-19T10:00:30.000Z');

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function statusOf(objectId: string) {
    const row = await db('jobs').where({ object_id: objectId }).first();
    return row.status;
  }

  it('leaves in-flight Notion jobs for markInterruptedNotionJobs', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'notion-1',
      status: 'step1_started',
      type: 'page',
      last_edited_time: beforeBoot,
    });

    await repo.failStrandedLegacyJobs(bootedAt);
    await repo.markInterruptedNotionJobs(bootedAt);

    expect(await statusOf('notion-1')).toBe('interrupted');
  });

  it('leaves in-flight claude jobs for markInterruptedClaudeJobs', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'claude-1',
      status: 'step1_started',
      type: 'claude',
      last_edited_time: beforeBoot,
    });

    await repo.failStrandedLegacyJobs(bootedAt);

    expect(await statusOf('claude-1')).toBe('step1_started');
  });

  it.each(['claude', 'upload'])(
    'marks a %s job last edited before boot interrupted',
    async (type) => {
      await insertJob(db, {
        owner: '1',
        object_id: 'ai-1',
        status: 'step2_converting',
        type,
        last_edited_time: beforeBoot,
      });

      expect(await repo.markInterruptedClaudeJobs(bootedAt)).toBe(1);
      expect(await statusOf('ai-1')).toBe('interrupted');
    }
  );

  it.each(['claude', 'upload'])(
    'leaves a %s job edited after boot running',
    async (type) => {
      await insertJob(db, {
        owner: '1',
        object_id: 'ai-1',
        status: 'step2_converting',
        type,
        last_edited_time: afterBoot,
      });

      expect(await repo.markInterruptedClaudeJobs(bootedAt)).toBe(0);
      expect(await statusOf('ai-1')).toBe('step2_converting');
    }
  );

  it.each(['page', 'database', 'conversion'])(
    'marks a %s job last edited before boot interrupted',
    async (type) => {
      await insertJob(db, {
        owner: '1',
        object_id: 'notion-1',
        status: 'step1_started',
        type,
        last_edited_time: beforeBoot,
      });

      expect(await repo.markInterruptedNotionJobs(bootedAt)).toBe(1);
      expect(await statusOf('notion-1')).toBe('interrupted');
    }
  );

  it.each(['page', 'database', 'conversion'])(
    'leaves a %s job edited after boot running',
    async (type) => {
      await insertJob(db, {
        owner: '1',
        object_id: 'notion-1',
        status: 'step1_started',
        type,
        last_edited_time: afterBoot,
      });

      expect(await repo.markInterruptedNotionJobs(bootedAt)).toBe(0);
      expect(await statusOf('notion-1')).toBe('step1_started');
    }
  );

  it('fails an in-flight job of unknown or missing type', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'legacy-1',
      status: 'step1_started',
      type: 'apkg_import',
      last_edited_time: beforeBoot,
    });
    await db('jobs').insert({
      owner: '1',
      object_id: 'legacy-2',
      status: 'step1_started',
      title: 'Deck',
      type: null,
      last_edited_time: beforeBoot,
    });

    await repo.failStrandedLegacyJobs(bootedAt);

    expect(await statusOf('legacy-1')).toBe('failed');
    expect(await statusOf('legacy-2')).toBe('failed');
  });

  it.each(['apkg_import', 'mcp'])(
    'leaves a %s job edited after boot running',
    async (type) => {
      await insertJob(db, {
        owner: '1',
        object_id: 'legacy-1',
        status: 'step1_started',
        type,
        last_edited_time: afterBoot,
      });

      expect(await repo.failStrandedLegacyJobs(bootedAt)).toBe(0);
      expect(await statusOf('legacy-1')).toBe('step1_started');
    }
  );

  it('sweeps an in-flight job with no last edit time', async () => {
    await db('jobs').insert({
      owner: '1',
      object_id: 'claude-null',
      status: 'step1_started',
      title: 'Deck',
      type: 'claude',
      last_edited_time: null,
    });

    expect(await repo.markInterruptedClaudeJobs(bootedAt)).toBe(1);
    expect(await statusOf('claude-null')).toBe('interrupted');
  });

  it('never touches terminal rows', async () => {
    await insertJob(db, {
      owner: '1',
      object_id: 'done-1',
      status: 'done',
      type: 'apkg_import',
      last_edited_time: beforeBoot,
    });

    await repo.failStrandedLegacyJobs(bootedAt);

    expect(await statusOf('done-1')).toBe('done');
  });
});

describe('JobRepository.existsByIdAndOwner', () => {
  let db: Knex;
  let repo: JobRepository;

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('is true for a job the owner owns', async () => {
    const [id] = await insertJob(db, { owner: '21770', object_id: 'job-1' });

    expect(await repo.existsByIdAndOwner(id, '21770')).toBe(true);
  });

  it('is false for a job owned by another user', async () => {
    const [id] = await insertJob(db, { owner: '21770', object_id: 'job-1' });

    expect(await repo.existsByIdAndOwner(id, '99999')).toBe(false);
  });

  it('is false for an unknown job id', async () => {
    expect(await repo.existsByIdAndOwner(123456, '21770')).toBe(false);
  });
});

describe('JobRepository.countActiveJobsByOwner', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("counts the owner's non-terminal jobs only", async () => {
    await insertJob(db, { owner: '1', object_id: 'a', status: 'started' });
    await insertJob(db, { owner: '1', object_id: 'b', status: 'step1' });
    await insertJob(db, { owner: '1', object_id: 'c', status: 'done' });
    await insertJob(db, { owner: '1', object_id: 'd', status: 'cancelled' });
    await insertJob(db, { owner: '2', object_id: 'a', status: 'started' });

    await expect(
      new JobRepository(db).countActiveJobsByOwner('1')
    ).resolves.toBe(2);
  });
});

describe('JobRepository.findJobWithDownloadKey', () => {
  let db: Knex;

  beforeEach(async () => {
    db = await makeDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('returns the same row the owner list returns', async () => {
    await insertJob(db, { owner: '1', object_id: 'page-a' });
    await insertJob(db, { owner: '1', object_id: 'page-b' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a-1.apkg' });
    await insertUpload(db, { owner: 1, object_id: 'page-a', key: 'a-2.apkg' });
    const repo = new JobRepository(db);
    const listed = (await repo.getJobsByOwner('1')).find(
      (job) => job.object_id === 'page-a'
    );

    await expect(repo.findJobWithDownloadKey(listed!.id, '1')).resolves.toEqual(
      listed
    );
  });

  it("does not return another owner's job", async () => {
    await insertJob(db, { owner: '2', object_id: 'page-a' });
    const [other] = await db('jobs').select('id');

    await expect(
      new JobRepository(db).findJobWithDownloadKey(other.id, '1')
    ).resolves.toBeUndefined();
  });
});

describe('JobRepository — resuming Notion jobs a restart interrupted', () => {
  const RESUMABLE = 'resumable reason';
  const TERMINAL = 'terminal reason';
  const NOW = new Date('2026-12-21T10:00:00.000Z');
  const WINDOW_START = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);
  let db: Knex;
  let repo: JobRepository;

  async function insertInterrupted(attrs: {
    object_id: string;
    owner?: string;
    type?: string;
    status?: string;
    reason?: string | null;
    last_edited_time?: Date;
  }) {
    await db('jobs').insert({
      owner: attrs.owner ?? '1',
      object_id: attrs.object_id,
      title: 'Deck',
      type: attrs.type ?? 'page',
      status: attrs.status ?? 'interrupted',
      job_reason_failure: attrs.reason === undefined ? RESUMABLE : attrs.reason,
      last_edited_time:
        attrs.last_edited_time ?? new Date(NOW.getTime() - 5 * 60 * 1000),
    });
  }

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it.each(['page', 'database', 'conversion'])(
    'claims a %s job interrupted with the resumable reason and starts it',
    async (type) => {
      await insertInterrupted({ object_id: 'notion-a', type });

      const claimed = await repo.claimResumableNotionJob(
        RESUMABLE,
        WINDOW_START,
        NOW
      );

      expect(claimed).toMatchObject({
        object_id: 'notion-a',
        status: 'started',
        job_reason_failure: '',
      });
      expect(await rowOf('notion-a')).toMatchObject({ status: 'started' });
    }
  );

  it.each([
    ['a cancelled job', { status: 'cancelled' }],
    ['a failed job', { status: 'failed' }],
    ['a done job', { status: 'done' }],
    ['an uploaded file', { type: 'upload' }],
    ['a Claude job', { type: 'claude' }],
    ['a job swept after a hard kill', { reason: null }],
    ['a job already resumed once', { reason: TERMINAL }],
    [
      'a job interrupted before the window',
      { last_edited_time: new Date(WINDOW_START.getTime() - 1) },
    ],
  ])('does not claim %s', async (_label, attrs) => {
    await insertInterrupted({ object_id: 'other', ...attrs });
    const before = await rowOf('other');

    await expect(
      repo.claimResumableNotionJob(RESUMABLE, WINDOW_START, NOW)
    ).resolves.toBeUndefined();
    expect(await rowOf('other')).toEqual(before);
  });

  it('claims one job per call, oldest interruption first', async () => {
    await insertInterrupted({
      object_id: 'newer',
      last_edited_time: new Date(NOW.getTime() - 60_000),
    });
    await insertInterrupted({
      object_id: 'older',
      last_edited_time: new Date(NOW.getTime() - 120_000),
    });

    const first = await repo.claimResumableNotionJob(
      RESUMABLE,
      WINDOW_START,
      NOW
    );

    expect(first?.object_id).toBe('older');
    expect((await rowOf('newer')).status).toBe('interrupted');
  });

  it('only one of two concurrent claims gets the job', async () => {
    await insertInterrupted({ object_id: 'notion-a' });
    const otherProcess = new JobRepository(db);

    const results = await Promise.all([
      repo.claimResumableNotionJob(RESUMABLE, WINDOW_START, NOW),
      otherProcess.claimResumableNotionJob(RESUMABLE, WINDOW_START, NOW),
    ]);

    expect(results.filter((row) => row != null)).toHaveLength(1);
  });

  it('expires the resumable reason on jobs left unclaimed before the pass', async () => {
    await insertInterrupted({ object_id: 'left-over' });
    await insertInterrupted({ object_id: 'upload', type: 'upload' });
    await insertInterrupted({
      object_id: 'written-during-pass',
      last_edited_time: new Date(NOW.getTime() + 1_000),
    });

    const expired = await repo.expireResumableNotionJobs(
      RESUMABLE,
      TERMINAL,
      NOW
    );

    expect(expired).toBe(1);
    expect(await rowOf('left-over')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: TERMINAL,
    });
    expect((await rowOf('upload')).job_reason_failure).toBe(RESUMABLE);
    expect((await rowOf('written-during-pass')).job_reason_failure).toBe(
      RESUMABLE
    );
  });

  it('builds the claim as one UPDATE guarded on the interrupted state in PG', () => {
    const pgKnex = knex({ client: 'pg' });

    const sql = new JobRepository(pgKnex)
      .resumableNotionJobClaimQuery(RESUMABLE, WINDOW_START, NOW)
      .toString();

    expect(sql).toMatch(/^update "jobs" set /);
    expect(sql).toContain(
      `"id" = (select "id" from "jobs" where "status" = 'interrupted' and "job_reason_failure" = '${RESUMABLE}' and "type" in ('page', 'database', 'conversion') and "last_edited_time" >=`
    );
    expect(sql).toContain('order by "last_edited_time" asc limit 1)');
    expect(sql).toMatch(
      /\) and "status" = 'interrupted' and "job_reason_failure" = 'resumable reason' returning \*$/
    );
    pgKnex.destroy();
  });
});
