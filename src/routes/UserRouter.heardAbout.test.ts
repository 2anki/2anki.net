import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import { track } from '../services/events/track';

const SECRET = 'heard-about-route-secret';
const NOW = new Date('2026-12-14T12:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.string('password');
    t.boolean('email_verified').defaultTo(false);
    t.boolean('patreon').defaultTo(false);
    t.string('stripe_customer_id');
    t.integer('pdf_prints_this_month').defaultTo(0);
    t.timestamp('prints_month_started_at');
    t.timestamp('created_at');
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
    t.timestamp('created_at');
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  await db.schema.createTable('heard_about_answers', (t) => {
    t.integer('owner').primary();
    t.string('source', 32).nullable();
    t.string('detail', 200).nullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  return db;
}

async function addAccount(daysOld: number): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email: `learner-${daysOld}@example.com`,
    password: 'hash',
    created_at: new Date(NOW.getTime() - daysOld * DAY_MS),
  });
  return id;
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

const storedAnswers = () =>
  holder.db!('heard_about_answers').select('owner', 'source', 'detail');

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('SECRET', SECRET);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.mocked(track).mockClear();
  holder.db = await makeDatabase();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(UserRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const call = (method: string, cookie = '', body?: unknown) =>
  fetch(`${base}/api/users/me/heard-about`, {
    method,
    headers: {
      cookie,
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const askState = async (cookie: string) => {
  const res = await call('GET', cookie);
  return { status: res.status, body: await res.json() };
};

describe('GET /api/users/me/heard-about', () => {
  it('refuses a signed-out visitor', async () => {
    expect((await call('GET')).status).toBe(401);
  });

  it('asks an account made in the last 30 days that has not been asked', async () => {
    const cookie = await sessionFor(await addAccount(3));

    await expect(askState(cookie)).resolves.toEqual({
      status: 200,
      body: { ask: true },
    });
  });

  it('does not ask an account older than 30 days', async () => {
    const cookie = await sessionFor(await addAccount(31));

    await expect(askState(cookie)).resolves.toEqual({
      status: 200,
      body: { ask: false },
    });
  });

  it.each([
    ['answered', { source: 'search' }],
    ['closed', { source: null }],
  ])('does not ask again once the question was %s', async (_label, body) => {
    const cookie = await sessionFor(await addAccount(3));
    await call('POST', cookie, body);

    await expect(askState(cookie)).resolves.toEqual({
      status: 200,
      body: { ask: false },
    });
  });
});

describe('POST /api/users/me/heard-about', () => {
  it('refuses a signed-out visitor and stores nothing', async () => {
    const res = await call('POST', '', { source: 'search' });

    expect(res.status).toBe(401);
    await expect(storedAnswers()).resolves.toEqual([]);
  });

  it('stores the chosen answer on the account and counts it', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);

    const res = await call('POST', cookie, { source: 'friend_or_classmate' });

    expect(res.status).toBe(204);
    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: 'friend_or_classmate', detail: null },
    ]);
    expect(track).toHaveBeenCalledWith('heard_about_answered', {
      userId: owner,
      props: { source: 'friend_or_classmate' },
    });
  });

  it('records a closed question as final with no answer', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);

    const res = await call('POST', cookie, { source: null });

    expect(res.status).toBe(204);
    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: null, detail: null },
    ]);
    expect(track).toHaveBeenCalledWith('heard_about_dismissed', {
      userId: owner,
    });
  });

  it.each([['podcast'], ['toString'], [42], [undefined]])(
    'refuses %s as an answer',
    async (source) => {
      const cookie = await sessionFor(await addAccount(3));

      const res = await call('POST', cookie, { source });

      expect(res.status).toBe(400);
      await expect(storedAnswers()).resolves.toEqual([]);
    }
  );

  it('keeps the first answer when a second one arrives', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);
    await call('POST', cookie, { source: null });
    vi.mocked(track).mockClear();

    const res = await call('POST', cookie, { source: 'search' });

    expect(res.status).toBe(204);
    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: null, detail: null },
    ]);
    expect(track).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/users/me/heard-about', () => {
  it('adds the free text to an answer and keeps it out of analytics', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);
    await call('POST', cookie, { source: 'youtube_or_tiktok' });
    vi.mocked(track).mockClear();

    const res = await call('PATCH', cookie, { detail: '  a study channel  ' });

    expect(res.status).toBe(204);
    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: 'youtube_or_tiktok', detail: 'a study channel' },
    ]);
    expect(track).not.toHaveBeenCalled();
  });

  it('does not attach text to a closed question', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);
    await call('POST', cookie, { source: null });

    const res = await call('PATCH', cookie, { detail: 'late thought' });

    expect(res.status).toBe(204);
    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: null, detail: null },
    ]);
  });

  it('keeps the first text when a second one arrives', async () => {
    const owner = await addAccount(3);
    const cookie = await sessionFor(owner);
    await call('POST', cookie, { source: 'search' });
    await call('PATCH', cookie, { detail: 'first' });

    await call('PATCH', cookie, { detail: 'second' });

    await expect(storedAnswers()).resolves.toEqual([
      { owner, source: 'search', detail: 'first' },
    ]);
  });

  it.each([[''], ['   '], ['x'.repeat(201)], [7]])(
    'refuses %s as the free text',
    async (detail) => {
      const owner = await addAccount(3);
      const cookie = await sessionFor(owner);
      await call('POST', cookie, { source: 'search' });

      const res = await call('PATCH', cookie, { detail });

      expect(res.status).toBe(400);
      await expect(storedAnswers()).resolves.toEqual([
        { owner, source: 'search', detail: null },
      ]);
    }
  );

  it('refuses a signed-out visitor', async () => {
    expect((await call('PATCH', '', { detail: 'hello' })).status).toBe(401);
  });
});
