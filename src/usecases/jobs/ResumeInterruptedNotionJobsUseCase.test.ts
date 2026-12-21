import knex, { Knex } from 'knex';
import { vi, type Mock } from 'vitest';

import JobRepository from '../../data_layer/JobRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import TokenRepository from '../../data_layer/TokenRepository';
import { UserPassRepository } from '../../data_layer/UserPassRepository';
import AuthenticationService from '../../services/AuthenticationService';
import {
  ConversionChildCrashedError,
  createWorkerTerminationError,
  NOTION_RESUMING_REASON,
  WORKER_INTERRUPTED_REASON,
} from '../../lib/workerTermination';
import { CONVERSION_PROCESS_CRASHED_REASON } from './jobFailureReason';
import { MONTHLY_CARD_LIMIT } from '../../lib/limits';
import type { ConversionWorkerRequest } from '../../lib/conversionRequestTypes';
import {
  isResumableNotionRequest,
  MAX_RESUMES_PER_PASS,
  RESUME_WINDOW_MS,
  ResumeInterruptedNotionJobsUseCase,
} from './ResumeInterruptedNotionJobsUseCase';
import { ResolveOwnerPayingUseCase } from './ResolveOwnerPayingUseCase';

const NOW = new Date('2026-12-21T10:00:00.000Z');
const FREE_OWNER = '1';
const SUBSCRIBER_OWNER = '2';
const PASS_OWNER = '3';
const LIFETIME_OWNER = '4';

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
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('email');
    t.boolean('patreon').defaultTo(false);
    t.integer('cards_used_this_month').defaultTo(0);
    t.timestamp('cards_month_started_at');
    t.boolean('disposable_email').defaultTo(false);
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.boolean('active');
    t.string('email');
    t.string('linked_email');
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  await db('users').insert([
    { id: 1, email: 'free@example.com' },
    { id: 2, email: 'subscriber@example.com' },
    { id: 3, email: 'pass@example.com' },
    { id: 4, email: 'lifetime@example.com', patreon: true },
  ]);
  await db('subscriptions').insert({
    active: true,
    email: 'payer@example.com',
    linked_email: 'subscriber@example.com',
  });
  await db('user_passes').insert({
    user_id: 3,
    kind: 'week',
    expires_at: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
  });
  return db;
}

describe('ResumeInterruptedNotionJobsUseCase', () => {
  let db: Knex;
  let dispatch: Mock<(request: ConversionWorkerRequest) => Promise<void>>;

  function buildUseCase() {
    const users = new UsersRepository(db);
    return new ResumeInterruptedNotionJobsUseCase({
      jobs: new JobRepository(db),
      users,
      paying: new ResolveOwnerPayingUseCase(
        users,
        new AuthenticationService(new TokenRepository(db), users),
        new UserPassRepository(db),
        db
      ),
      dispatch,
    });
  }

  async function insertJob(attrs: {
    object_id: string;
    owner?: string;
    type?: string;
    status?: string;
    reason?: string | null;
    last_edited_time?: Date;
  }) {
    await db('jobs').insert({
      owner: attrs.owner ?? SUBSCRIBER_OWNER,
      object_id: attrs.object_id,
      title: `Deck ${attrs.object_id}`,
      type: attrs.type ?? 'page',
      status: attrs.status ?? 'interrupted',
      job_reason_failure:
        attrs.reason === undefined ? NOTION_RESUMING_REASON : attrs.reason,
      last_edited_time:
        attrs.last_edited_time ?? new Date(NOW.getTime() - 5 * 60 * 1000),
    });
  }

  async function rowOf(objectId: string) {
    return db('jobs').where({ object_id: objectId }).first();
  }

  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeEach(async () => {
    db = await makeDb();
    dispatch = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.destroy();
  });

  it('re-runs a Notion page the restart interrupted, with the stored job details', async () => {
    await insertJob({ object_id: 'page-a' });
    const [{ id }] = await db('jobs').select('id');

    const summary = await buildUseCase().execute(NOW);

    expect(summary).toEqual({ resumed: 1, refused: 0, expired: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      id: 'page-a',
      owner: SUBSCRIBER_OWNER,
      type: 'page',
      title: 'Deck page-a',
      jobDbId: id,
      isPaying: true,
    });
    expect((await rowOf('page-a')).status).toBe('started');
  });

  it('queues a job stored as a generic conversion without a type, as the route did', async () => {
    await insertJob({ object_id: 'generic', type: 'conversion' });

    await buildUseCase().execute(NOW);

    expect(dispatch.mock.calls[0][0]).not.toHaveProperty('type');
  });

  it.each([
    ['user-cancelled', { status: 'cancelled', reason: 'Cancelled' }],
    ['failed with an error', { status: 'failed', reason: 'Boom' }],
    ['an uploaded file', { type: 'upload', reason: WORKER_INTERRUPTED_REASON }],
    ['an uploaded file with the Notion reason', { type: 'upload' }],
    ['a Claude job', { type: 'claude' }],
    ['already resumed once', { reason: WORKER_INTERRUPTED_REASON }],
    ['swept after a hard kill', { reason: null }],
    ['restarted by the user meanwhile', { status: 'started', reason: '' }],
  ])('leaves a job %s alone', async (_label, attrs) => {
    await insertJob({ object_id: 'other', ...attrs });
    const before = await rowOf('other');

    await buildUseCase().execute(NOW);

    expect(dispatch).not.toHaveBeenCalled();
    expect(await rowOf('other')).toEqual(before);
  });

  it('does not resume a job interrupted longer ago than the window, and says so on the job', async () => {
    await insertJob({
      object_id: 'old',
      last_edited_time: new Date(NOW.getTime() - RESUME_WINDOW_MS - 1),
    });

    const summary = await buildUseCase().execute(NOW);

    expect(dispatch).not.toHaveBeenCalled();
    expect(summary.expired).toBe(1);
    expect(await rowOf('old')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it(`resumes at most ${MAX_RESUMES_PER_PASS} jobs per pass and marks the rest to start over`, async () => {
    for (let n = 0; n < MAX_RESUMES_PER_PASS + 2; n += 1) {
      await insertJob({
        object_id: `page-${n}`,
        last_edited_time: new Date(NOW.getTime() - (60 - n) * 1000),
      });
    }

    const summary = await buildUseCase().execute(NOW);

    expect(dispatch).toHaveBeenCalledTimes(MAX_RESUMES_PER_PASS);
    expect(summary).toEqual({
      resumed: MAX_RESUMES_PER_PASS,
      refused: 0,
      expired: 2,
    });
    const leftOver = await db('jobs').where({ status: 'interrupted' });
    expect(leftOver.map((row) => row.job_reason_failure)).toEqual([
      WORKER_INTERRUPTED_REASON,
      WORKER_INTERRUPTED_REASON,
    ]);
  });

  it('starts a job once when two processes run the pass together', async () => {
    await insertJob({ object_id: 'page-a' });

    await Promise.all([
      buildUseCase().execute(NOW),
      buildUseCase().execute(NOW),
    ]);

    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('never resumes a job twice: a resumed run the next restart interrupts stays interrupted', async () => {
    await insertJob({ object_id: 'page-a' });
    dispatch.mockRejectedValueOnce(createWorkerTerminationError());

    await buildUseCase().execute(NOW);
    await settle();

    expect(await rowOf('page-a')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
    const later = new Date(NOW.getTime() + 15 * 60 * 1000);
    await buildUseCase().execute(later);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('marks a resumed run failed when its conversion process crashes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await insertJob({ object_id: 'page-a' });
    dispatch.mockRejectedValueOnce(
      new ConversionChildCrashedError({
        exitCode: null,
        signal: 'SIGKILL',
        lastRssBytes: null,
        reason: 'exit',
      })
    );

    await buildUseCase().execute(NOW);
    await settle();

    expect(await rowOf('page-a')).toMatchObject({
      status: 'failed',
      job_reason_failure: CONVERSION_PROCESS_CRASHED_REASON,
    });
  });

  it('resumes a free account under the monthly card limit as not paying', async () => {
    await insertJob({ object_id: 'page-a', owner: FREE_OWNER });

    await buildUseCase().execute(NOW);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ owner: FREE_OWNER, isPaying: false })
    );
  });

  it('refuses a free account over the monthly card limit, as a fresh conversion would', async () => {
    await db('users')
      .where({ id: 1 })
      .update({ cards_used_this_month: MONTHLY_CARD_LIMIT });
    await insertJob({ object_id: 'page-a', owner: FREE_OWNER });

    const summary = await buildUseCase().execute(NOW);

    expect(dispatch).not.toHaveBeenCalled();
    expect(summary).toEqual({ resumed: 0, refused: 1, expired: 0 });
    expect(await rowOf('page-a')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it('keeps a free account to one conversion at a time', async () => {
    await insertJob({
      object_id: 'first',
      owner: FREE_OWNER,
      last_edited_time: new Date(NOW.getTime() - 120_000),
    });
    await insertJob({
      object_id: 'second',
      owner: FREE_OWNER,
      last_edited_time: new Date(NOW.getTime() - 60_000),
    });

    const summary = await buildUseCase().execute(NOW);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'first' })
    );
    expect(summary).toEqual({ resumed: 1, refused: 1, expired: 0 });
    expect((await rowOf('second')).job_reason_failure).toBe(
      WORKER_INTERRUPTED_REASON
    );
  });

  it.each([
    ['a subscriber', SUBSCRIBER_OWNER],
    ['a pass holder', PASS_OWNER],
    ['a lifetime account', LIFETIME_OWNER],
  ])(
    'resumes %s as paying, past the free card limit and alongside another job',
    async (_label, owner) => {
      await db('users')
        .where({ id: Number(owner) })
        .update({ cards_used_this_month: MONTHLY_CARD_LIMIT * 10 });
      await insertJob({ object_id: 'running', owner, status: 'started' });
      await insertJob({ object_id: 'page-a', owner });

      await buildUseCase().execute(NOW);

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'page-a', owner, isPaying: true })
      );
    }
  );

  it('refuses a subscriber who cancelled since the drain and is over the free card limit', async () => {
    await db('subscriptions')
      .where({ linked_email: 'subscriber@example.com' })
      .update({ active: false });
    await db('users')
      .where({ id: 2 })
      .update({ cards_used_this_month: MONTHLY_CARD_LIMIT });
    await insertJob({ object_id: 'page-a', owner: SUBSCRIBER_OWNER });

    const summary = await buildUseCase().execute(NOW);

    expect(dispatch).not.toHaveBeenCalled();
    expect(summary).toEqual({ resumed: 0, refused: 1, expired: 0 });
    expect(await rowOf('page-a')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it('keeps going when a job cannot be resumed and its refusal cannot be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await insertJob({
      object_id: 'broken',
      owner: FREE_OWNER,
      last_edited_time: new Date(NOW.getTime() - 120_000),
    });
    await insertJob({
      object_id: 'page-b',
      last_edited_time: new Date(NOW.getTime() - 60_000),
    });
    await insertJob({
      object_id: 'old',
      last_edited_time: new Date(NOW.getTime() - RESUME_WINDOW_MS - 1),
    });
    const users = new UsersRepository(db);
    const realPaying = new ResolveOwnerPayingUseCase(
      users,
      new AuthenticationService(new TokenRepository(db), users),
      new UserPassRepository(db),
      db
    );
    const jobs = new JobRepository(db);
    vi.spyOn(jobs, 'updateJobStatus').mockRejectedValueOnce(
      new Error('database unavailable')
    );

    const summary = await new ResumeInterruptedNotionJobsUseCase({
      jobs,
      users,
      paying: {
        execute: (owner, now) =>
          owner === FREE_OWNER
            ? Promise.reject(new Error('lookup failed'))
            : realPaying.execute(owner, now),
      },
      dispatch,
    }).execute(NOW);

    expect(summary).toEqual({ resumed: 1, refused: 1, expired: 1 });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'page-b' })
    );
    expect(await rowOf('old')).toMatchObject({
      status: 'interrupted',
      job_reason_failure: WORKER_INTERRUPTED_REASON,
    });
  });

  it('treats an expired pass as free', async () => {
    await db('user_passes')
      .where({ user_id: 3 })
      .update({ expires_at: new Date(NOW.getTime() - 1) });
    await insertJob({ object_id: 'page-a', owner: PASS_OWNER });

    await buildUseCase().execute(NOW);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ isPaying: false })
    );
  });
});

describe('isResumableNotionRequest', () => {
  const plain: ConversionWorkerRequest = {
    id: 'page-a',
    owner: '1',
    isPaying: true,
    type: 'page',
    title: 'Deck',
    jobDbId: 7,
    anonId: 'anon',
    signupOrigin: 'search',
    requestId: 'req-1',
  };

  it('accepts a request the job row can rebuild', () => {
    expect(isResumableNotionRequest(plain)).toBe(true);
  });

  it.each([
    ['a chosen front field', { frontField: 'Term' }],
    ['a chosen back field', { backField: 'Definition' }],
    ['a rescue rule', { rescueRule: 'paragraphs' as const }],
    ['a signed-in wall arm', { wallSplitArm: 'control' as const }],
  ])(
    'refuses a request with %s, which the job row does not keep',
    (_label, extra) => {
      expect(isResumableNotionRequest({ ...plain, ...extra })).toBe(false);
    }
  );
});
