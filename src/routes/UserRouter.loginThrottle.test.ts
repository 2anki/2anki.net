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
import { createPasswordAttemptsTable } from '../test/passwordAttemptsTable';
import { answerDummyPasswordComparesInstantly } from '../test/fastDummyPasswordCompare';
import ErrorHandler from './middleware/ErrorHandler';

const EMAIL = 'learner@example.com';
const OTHER_EMAIL = 'classmate@example.com';
const LEGACY_USERNAME = 'oldlearner';
const SAMPLE_PW = '12345678';
const WRONG_PW = '87654321';
const SCHOOL_IP = '203.0.113.7';
const HOME_IP = '198.51.100.20';
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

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

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T09:00:00Z'));
  vi.stubEnv('SECRET', 'login-throttle-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'login-throttle-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  holder.sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  answerDummyPasswordComparesInstantly();
  holder.db = await makeDatabase();
  const hash = bcrypt.hashSync(SAMPLE_PW, 4);
  await holder.db('users').insert([
    { name: 'Learner', email: EMAIL, password: hash, email_verified: true },
    {
      name: 'Classmate',
      email: OTHER_EMAIL,
      password: hash,
      email_verified: true,
    },
    {
      name: 'Old learner',
      email: LEGACY_USERNAME,
      password: hash,
      email_verified: false,
    },
  ]);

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

function login(email: string, secret: string, ip = SCHOOL_IP, query = '') {
  return fetch(`${base}/api/users/login${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ email, password: secret }),
  });
}

async function failTimes(count: number, email: string, ip = SCHOOL_IP) {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    statuses.push((await login(email, WRONG_PW, ip)).status);
  }
  return statuses;
}

describe('POST /api/users/login throttling', () => {
  it('answers 429 with the generic error shape after 10 wrong passwords for one account', async () => {
    expect(await failTimes(10, EMAIL)).toEqual(Array(10).fill(401));

    const limited = await login(EMAIL, WRONG_PW);

    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('900');
    expect(await limited.json()).toEqual({
      message:
        'Too many sign-in attempts. Try again in 15 minutes, or sign in with an email link.',
      code: 'rate_limited',
    });
  });

  it('refuses the correct password once the account is throttled', async () => {
    await failTimes(10, EMAIL);

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(429);
  });

  it('signs in with the correct password after nine wrong ones', async () => {
    await failTimes(9, EMAIL);

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('counts the same account across case and spacing of the address', async () => {
    await failTimes(5, EMAIL);
    await failTimes(5, `  ${EMAIL.toUpperCase()} `);

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(429);
  });

  it('throttles a legacy username the same way', async () => {
    await failTimes(10, LEGACY_USERNAME);

    expect((await login(LEGACY_USERNAME, SAMPLE_PW)).status).toBe(429);
  });

  it('shares one count across the case of a legacy username', async () => {
    await failTimes(5, 'OldLearner');
    await failTimes(5, LEGACY_USERNAME);

    expect((await login('OldLearner', SAMPLE_PW)).status).toBe(429);
  });

  it('counts an unknown address like a known one', async () => {
    expect(await failTimes(10, 'nobody@example.com')).toEqual(
      Array(10).fill(401)
    );

    expect((await login('nobody@example.com', WRONG_PW)).status).toBe(429);
  });

  it('lets a classmate on the same network sign in after another account is throttled', async () => {
    await failTimes(12, EMAIL);

    expect((await login(OTHER_EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('lets the account owner sign in from another network while one network is throttled', async () => {
    await failTimes(12, EMAIL, SCHOOL_IP);

    expect((await login(EMAIL, SAMPLE_PW, HOME_IP)).status).toBe(200);
  });

  it('resets the account count after a successful sign-in', async () => {
    await failTimes(9, EMAIL);
    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);

    expect(await failTimes(9, EMAIL)).toEqual(Array(9).fill(401));
    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('lets the account sign in again once the 15-minute window has passed', async () => {
    await failTimes(10, EMAIL);
    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(429);

    vi.setSystemTime(Date.now() + FIFTEEN_MINUTES_MS);

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('does not extend the window while the account is throttled', async () => {
    await failTimes(10, EMAIL);
    vi.setSystemTime(Date.now() + FIFTEEN_MINUTES_MS - 1000);
    expect((await login(EMAIL, WRONG_PW)).status).toBe(429);

    vi.setSystemTime(Date.now() + 1000);

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('throttles a network only after 200 failures across accounts', async () => {
    for (let account = 0; account < 20; account += 1) {
      expect(await failTimes(10, `student${account}@example.com`)).toEqual(
        Array(10).fill(401)
      );
    }

    expect((await login(OTHER_EMAIL, SAMPLE_PW)).status).toBe(429);
    expect((await login(OTHER_EMAIL, SAMPLE_PW, HOME_IP)).status).toBe(200);
  });

  it('does not count a successful sign-in against the network', async () => {
    for (let account = 0; account < 19; account += 1) {
      await failTimes(10, `student${account}@example.com`);
    }
    await failTimes(9, EMAIL);
    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(200);

    expect((await login(OTHER_EMAIL, SAMPLE_PW)).status).toBe(200);
  });

  it('throttles a sign-in that returns to the MCP connector the same way', async () => {
    const connectorReturn = `?redirect=${encodeURIComponent('/mcp/authorize?client_id=c1&state=s1')}`;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await login(EMAIL, WRONG_PW, SCHOOL_IP, connectorReturn);
    }

    expect(
      (await login(EMAIL, SAMPLE_PW, SCHOOL_IP, connectorReturn)).status
    ).toBe(429);
  });

  it('still sends a throttled account an email sign-in link', async () => {
    await failTimes(10, EMAIL);

    const linkRequest = await fetch(`${base}/api/users/magic-link`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
        'x-forwarded-for': SCHOOL_IP,
      },
      body: JSON.stringify({ email: EMAIL, purpose: 'login' }),
    });

    expect(linkRequest.status).toBe(200);
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(1)
    );
  });

  it('logs a throttled attempt without the address or the network', async () => {
    await failTimes(10, EMAIL);
    await login(EMAIL, WRONG_PW);

    const throttled = vi
      .mocked(console.info)
      .mock.calls.filter(([key]) => key === 'auth.password_login');
    expect(throttled).toEqual([
      ['auth.password_login', { outcome: 'throttled_account' }],
    ]);
  });
});
