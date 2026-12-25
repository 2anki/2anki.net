import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendMagicLinkEmail: null as Mock | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendMagicLinkEmail: (...args: unknown[]) =>
      holder.sendMagicLinkEmail?.(...args),
    isRecipientSuppressed: async () => false,
  })),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import knex from 'knex';

import UserRouter from './UserRouter';
import ErrorHandler from './middleware/ErrorHandler';
import { answerDummyPasswordComparesInstantly } from '../test/fastDummyPasswordCompare';
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import { resetMagicLinkDeliveriesForTesting } from '../services/magicLinkDeliveries';

const EMAIL = 'learner@example.com';
const UNKNOWN_EMAIL = 'nobody@example.com';
const SAMPLE_PW = '12345678';
const WRONG_PW = '87654321';
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ACCOUNT_WIDE_LIMIT = 20;
const THROTTLED = {
  message:
    'Too many sign-in attempts. Try again in 15 minutes, or sign in with an email link.',
  code: 'rate_limited',
};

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
    t.boolean('email_verified');
    t.boolean('patreon').defaultTo(false);
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.string('token', 128).unique();
    t.integer('owner');
    t.string('purpose', 20);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('expires_at');
    t.timestamp('used_at').nullable();
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('deleted_user_usage', (t) => {
    t.string('email_sha256').primary();
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token');
  });
  await createPasswordAttemptsTable(db);
  return db;
}

const servers: http.Server[] = [];

async function startServer(): Promise<string> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(cookieParser());
  app.use(UserRouter());
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: () => void
    ) => {
      if (err) {
        ErrorHandler(res, req, err);
      } else {
        next();
      }
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T09:00:00Z'));
  vi.stubEnv('SECRET', 'account-cap-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'account-cap-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  holder.sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
  resetMagicLinkDeliveriesForTesting();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  answerDummyPasswordComparesInstantly();
  holder.db = await makeDatabase();
  await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: bcrypt.hashSync(SAMPLE_PW, 4),
    email_verified: true,
  });
  base = await startServer();
});

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve()))
      )
  );
  await holder.db?.destroy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ipFor = (attempt: number) => `198.51.${100 + attempt}.${attempt + 1}`;

function login(email: string, secret: string, ip: string, origin = base) {
  return fetch(`${origin}/api/users/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ email, password: secret }),
  });
}

async function failFromManyNetworks(count: number, email: string) {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    statuses.push((await login(email, WRONG_PW, ipFor(attempt))).status);
  }
  return statuses;
}

describe('POST /api/users/login account-wide cap', () => {
  it('refuses the correct password after 20 wrong ones spread over 20 networks', async () => {
    expect(await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL)).toEqual(
      Array(ACCOUNT_WIDE_LIMIT).fill(401)
    );

    const refused = await login(EMAIL, SAMPLE_PW, '203.0.113.99');

    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('900');
    expect(await refused.json()).toEqual(THROTTLED);
  });

  it('signs in after 19 wrong passwords over 19 networks', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT - 1, EMAIL);

    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);
  });

  it('does not count attempts the per-network throttle refuses', async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < ACCOUNT_WIDE_LIMIT + 5; attempt += 1) {
      statuses.push((await login(EMAIL, WRONG_PW, '192.0.2.10')).status);
    }

    expect(statuses).toEqual([
      ...Array(10).fill(401),
      ...Array(ACCOUNT_WIDE_LIMIT - 5).fill(429),
    ]);
    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);
  });

  it('answers an unknown address exactly like a known one', async () => {
    const known = await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);
    const unknown = await failFromManyNetworks(
      ACCOUNT_WIDE_LIMIT,
      UNKNOWN_EMAIL
    );
    const knownRefusal = await login(EMAIL, WRONG_PW, '203.0.113.99');
    const unknownRefusal = await login(UNKNOWN_EMAIL, WRONG_PW, '203.0.113.98');

    expect(unknown).toEqual(known);
    expect(unknownRefusal.status).toBe(knownRefusal.status);
    expect(unknownRefusal.headers.get('retry-after')).toBe(
      knownRefusal.headers.get('retry-after')
    );
    expect(await unknownRefusal.json()).toEqual(await knownRefusal.json());
  });

  it('counts the address across case and spacing', async () => {
    await failFromManyNetworks(10, EMAIL);
    for (let attempt = 10; attempt < ACCOUNT_WIDE_LIMIT; attempt += 1) {
      await login(`  ${EMAIL.toUpperCase()} `, WRONG_PW, ipFor(attempt));
    }

    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(429);
  });

  it('keeps the count across a restart and across both deploy colors', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);

    const otherColor = await startServer();

    expect(
      (await login(EMAIL, SAMPLE_PW, '203.0.113.99', otherColor)).status
    ).toBe(429);
  });

  it('lets the account sign in once the 15-minute window has passed', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);
    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(429);

    vi.setSystemTime(Date.now() + FIFTEEN_MINUTES_MS);

    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);
  });

  it('does not extend the cool-down with refused attempts', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);
    vi.setSystemTime(Date.now() + FIFTEEN_MINUTES_MS - 1000);
    expect((await login(EMAIL, WRONG_PW, '203.0.113.99')).status).toBe(429);

    vi.setSystemTime(Date.now() + 1000);

    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);
  });

  it('clears the count when the right password goes through', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT - 1, EMAIL);
    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);

    expect(await failFromManyNetworks(ACCOUNT_WIDE_LIMIT - 1, EMAIL)).toEqual(
      Array(ACCOUNT_WIDE_LIMIT - 1).fill(401)
    );
    expect((await login(EMAIL, SAMPLE_PW, '203.0.113.99')).status).toBe(200);
  });

  it('lets only 20 of 30 parallel guesses reach the password check', async () => {
    const statuses = await Promise.all(
      Array.from(
        { length: 30 },
        async (_, attempt) =>
          (await login(EMAIL, WRONG_PW, ipFor(attempt))).status
      )
    );

    expect(statuses.filter((status) => status === 401)).toHaveLength(
      ACCOUNT_WIDE_LIMIT
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(10);
  });

  it('still signs a capped account in with an email link', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);

    const linkRequest = await fetch(`${base}/api/users/magic-link`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
        'x-forwarded-for': '203.0.113.99',
      },
      body: JSON.stringify({ email: EMAIL, purpose: 'login' }),
    });
    expect(linkRequest.status).toBe(200);
    const binding =
      linkRequest.headers
        .getSetCookie()
        .find((line) => line.startsWith('magic_link_binding='))
        ?.split(';')[0] ?? '';
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(1)
    );
    const [, token] = holder.sendMagicLinkEmail!.mock.calls[0];

    const signedIn = await fetch(`${base}/api/users/magic/${token}`, {
      headers: { cookie: binding, 'x-forwarded-for': '203.0.113.99' },
    });

    expect(signedIn.status).toBe(200);
    expect(
      signedIn.headers.getSetCookie().some((line) => line.startsWith('token='))
    ).toBe(true);
  });

  it('logs an account-wide refusal without the address or the network', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);
    await login(EMAIL, WRONG_PW, '203.0.113.99');

    const refusals = vi
      .mocked(console.info)
      .mock.calls.filter(([key]) => key === 'auth.password_login');
    expect(refusals).toEqual([
      ['auth.password_login', { outcome: 'throttled_account_wide' }],
    ]);
  });

  it('stores a keyed hash of the address, never the address itself', async () => {
    await failFromManyNetworks(1, EMAIL);

    const rows = await holder.db!('password_attempts').select('subject_hash');

    expect(rows).toEqual([
      { subject_hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(JSON.stringify(rows)).not.toContain('learner');
  });
});
