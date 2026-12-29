import fs from 'node:fs';
import path from 'node:path';
import knex, { Knex } from 'knex';
import { vi } from 'vitest';

import JobRepository from '../../data_layer/JobRepository';
import { clearSchedulerTimers } from '../../lib/scheduling/timerRegistry';
import { PM2_KILL_TIMEOUT_MS } from '../../lib/gracefulShutdown';
import {
  CONVERSION_TIMEOUT_MS,
  DEPLOY_SMOKE_PAGES,
  PAGE_TIMEOUT_MS,
} from '../../lib/deploySmoke/runDeploySmoke';
import {
  INTERRUPTED_JOB_SWEEP_DELAY_MS,
  scheduleInterruptedJobSweep,
} from './scheduleInterruptedJobSweep';

const REPO_ROOT = path.resolve(__dirname, '../../..');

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

describe('scheduleInterruptedJobSweep', () => {
  const bootedAt = new Date('2026-12-19T10:00:00.000Z');
  let db: Knex;
  let repo: JobRepository;

  async function insertRunningJob(
    objectId: string,
    type: string,
    lastEditedTime: Date
  ) {
    await db('jobs').insert({
      owner: '1',
      object_id: objectId,
      title: 'Deck',
      type,
      status: 'step2_converting',
      last_edited_time: lastEditedTime,
    });
  }

  async function statusOf(objectId: string) {
    const row = await db('jobs').where({ object_id: objectId }).first();
    return row.status;
  }

  beforeEach(async () => {
    db = await makeDb();
    repo = new JobRepository(db);
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(bootedAt);
  });

  afterEach(async () => {
    clearSchedulerTimers();
    vi.useRealTimers();
    await db.destroy();
  });

  it('does not sweep at boot', async () => {
    await insertRunningJob(
      'claude-old',
      'claude',
      new Date(bootedAt.getTime() - 60_000)
    );

    scheduleInterruptedJobSweep(repo, bootedAt);
    await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS - 1);

    expect(await statusOf('claude-old')).toBe('step2_converting');
  });

  it.each([
    ['claude', 'interrupted'],
    ['upload', 'interrupted'],
    ['page', 'interrupted'],
    ['database', 'interrupted'],
    ['conversion', 'interrupted'],
    ['apkg_import', 'failed'],
    ['mcp', 'failed'],
  ])(
    'sweeps a %s job last edited before boot once the delay passes',
    async (type, expected) => {
      await insertRunningJob(
        'orphan',
        type,
        new Date(bootedAt.getTime() - 60_000)
      );

      scheduleInterruptedJobSweep(repo, bootedAt);
      await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS);

      expect(await statusOf('orphan')).toBe(expected);
    }
  );

  it.each([
    'claude',
    'upload',
    'page',
    'database',
    'conversion',
    'apkg_import',
    'mcp',
  ])(
    'leaves a %s job edited after boot running after the delay',
    async (type) => {
      scheduleInterruptedJobSweep(repo, bootedAt);
      vi.setSystemTime(new Date(bootedAt.getTime() + 30_000));
      await insertRunningJob('live', type, new Date());

      await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS);

      expect(await statusOf('live')).toBe('step2_converting');
    }
  );

  it('logs how many jobs of each kind it swept', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const earlier = new Date(bootedAt.getTime() - 60_000);
    await insertRunningJob('claude-old', 'claude', earlier);
    await insertRunningJob('page-old', 'page', earlier);
    await insertRunningJob('import-old', 'apkg_import', earlier);

    scheduleInterruptedJobSweep(repo, bootedAt);
    await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS);

    expect(info).toHaveBeenCalledWith(
      '[startup] Swept jobs orphaned before boot',
      { bootedAt: bootedAt.toISOString(), claude: 1, notion: 1, legacy: 1 }
    );
    info.mockRestore();
  });

  it('never runs once graceful shutdown has cleared the scheduler timers', async () => {
    await insertRunningJob(
      'claude-old',
      'claude',
      new Date(bootedAt.getTime() - 60_000)
    );

    scheduleInterruptedJobSweep(repo, bootedAt);
    expect(clearSchedulerTimers()).toBe(1);
    await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS * 2);

    expect(await statusOf('claude-old')).toBe('step2_converting');
  });

  it('logs and keeps the process up when the sweep fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.destroy();

    scheduleInterruptedJobSweep(repo, bootedAt);
    await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS);

    expect(error).toHaveBeenCalledWith(
      '[startup] Sweep of jobs orphaned before boot failed',
      expect.any(Error)
    );
    error.mockRestore();
    db = await makeDb();
  });

  it('outlasts the old color on a deploy: both health checks, the smoke check, the Apache drain and pm2 kill_timeout', () => {
    const deployScript = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts/deploy-blue-green.sh'),
      'utf8'
    );
    const ecosystem = fs.readFileSync(
      path.join(REPO_ROOT, 'ecosystem.blue-green.config.js'),
      'utf8'
    );
    const drainSeconds = Number(
      /OLD_COLOR_DRAIN_SECONDS:-(\d+)/.exec(deployScript)?.[1]
    );
    const healthTries = Number(
      /for _ in \$\(seq 1 (\d+)\)/.exec(deployScript)?.[1]
    );
    const healthSleepSeconds = Number(
      /seq 1 \d+\); do[\s\S]*?sleep (\d+)/.exec(deployScript)?.[1]
    );
    const killTimeoutMs = Number(/kill_timeout: (\d+)/.exec(ecosystem)?.[1]);

    const smokeBudgetMs =
      (DEPLOY_SMOKE_PAGES.length + 1) * PAGE_TIMEOUT_MS + CONVERSION_TIMEOUT_MS;

    expect(killTimeoutMs).toBe(PM2_KILL_TIMEOUT_MS);
    expect(deployScript).toMatch(/run_smoke "http/);
    const oldColorLifetimeMs =
      2 * healthTries * healthSleepSeconds * 1000 +
      smokeBudgetMs +
      drainSeconds * 1000 +
      killTimeoutMs;
    expect(Number.isNaN(oldColorLifetimeMs)).toBe(false);
    expect(INTERRUPTED_JOB_SWEEP_DELAY_MS).toBeGreaterThan(
      oldColorLifetimeMs + 60_000
    );
  });

  it('outlasts an old color that waited for uploads until its retire-by time', () => {
    const deployScript = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts/deploy-blue-green.sh'),
      'utf8'
    );
    const secondsFrom = (pattern: RegExp) =>
      Number(pattern.exec(deployScript)?.[1]);
    const lastReadSeconds =
      secondsFrom(/UPLOAD_POLL_SECONDS:-(\d+)/) +
      secondsFrom(/uploads_in_progress\(\) \{\n\s+curl .*--max-time (\d+)/);
    const oldColorLifetimeMs =
      (secondsFrom(/OLD_COLOR_RETIRE_BY_SECONDS:-(\d+)/) + lastReadSeconds) *
        1000 +
      PM2_KILL_TIMEOUT_MS;

    expect(INTERRUPTED_JOB_SWEEP_DELAY_MS).toBeGreaterThan(
      oldColorLifetimeMs + 60_000
    );
  });

  it('server.ts schedules the sweep once, against a boot time taken before it listens, and sweeps nothing at boot', () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, 'src/server.ts'),
      'utf8'
    );
    const serveStart = source.indexOf('const serve = async () => {');
    const bootedAtIndex = source.indexOf(
      'const bootedAt = new Date();',
      serveStart
    );
    const listenIndex = source.indexOf('server.listen(', serveStart);

    expect(source.match(/scheduleInterruptedJobSweep\(/g) ?? []).toHaveLength(
      1
    );
    expect(source).toContain(
      'scheduleInterruptedJobSweep(new JobRepository(database), bootedAt)'
    );
    const sweepIndex = source.indexOf(
      'scheduleInterruptedJobSweep(new',
      serveStart
    );
    const signalHandlersIndex = source.indexOf(
      'registerSignalHandlers(server, database);',
      serveStart
    );

    expect(bootedAtIndex).toBeGreaterThan(serveStart);
    expect(bootedAtIndex).toBeLessThan(listenIndex);
    expect(sweepIndex).toBeGreaterThan(signalHandlersIndex);
    expect(sweepIndex).toBeLessThan(
      source.indexOf('await setupDatabase(', serveStart)
    );
    expect(source).not.toMatch(/markInterrupted\w+Jobs|failStrandedLegacyJobs/);
  });
});
