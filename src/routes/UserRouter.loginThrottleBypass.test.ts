import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({
    sendMagicLinkEmail: vi.fn().mockResolvedValue({ suppressed: false }),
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
const DOTTED_ACCOUNT = 'istanbul@example.com';
const DOTTED_CAPITAL_SPELLING = '\u0130stanbul@example.com';
const UNKNOWN_EMAIL = 'nobody@example.com';
const SAMPLE_PW = '12345678';
const WRONG_PW = '87654321';
const SCHOOL_IP = '203.0.113.7';
const THROTTLED_BODY = {
  message:
    'Too many sign-in attempts. Try again in 15 minutes, or sign in with an email link.',
  code: 'rate_limited',
};

type SqliteConnection = {
  function: (
    name: string,
    options: { deterministic: boolean },
    implementation: (value: string | null) => string | null
  ) => void;
};

function postgresLikeLower(value: string | null): string | null {
  if (value == null) {
    return null;
  }
  return Array.from(value)
    .map((char) => (char === '\u0130' ? 'i' : char.toLowerCase()))
    .join('');
}

async function makeDatabase(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate: (
        connection: SqliteConnection,
        done: (error: Error | null, connection: SqliteConnection) => void
      ) => {
        connection.function(
          'lower',
          { deterministic: true },
          postgresLikeLower
        );
        done(null, connection);
      },
    },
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
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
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
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  answerDummyPasswordComparesInstantly();
  holder.db = await makeDatabase();
  const hash = bcrypt.hashSync(SAMPLE_PW, 4);
  await holder.db('users').insert([
    { name: 'Learner', email: EMAIL, password: hash, email_verified: true },
    {
      name: 'Dotted',
      email: DOTTED_ACCOUNT,
      password: hash,
      email_verified: true,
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

function login(email: string, secret: string, ip = SCHOOL_IP) {
  return fetch(`${base}/api/users/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ email, password: secret }),
  });
}

async function failTimes(count: number, email: string) {
  const statuses: number[] = [];
  for (let attempt = 0; attempt < count; attempt += 1) {
    statuses.push((await login(email, WRONG_PW)).status);
  }
  return statuses;
}

async function burst(count: number, email: string) {
  const database = holder.db as Knex;
  const heldConnection = await database.client.acquireConnection();
  const pending = Array.from({ length: count }, () => login(email, WRONG_PW));
  await vi.waitFor(
    () => expect(database.client.pool.numPendingAcquires()).toBe(count),
    { timeout: 5000 }
  );
  database.client.releaseConnection(heldConnection);
  const responses = await Promise.all(pending);
  return responses.map((response) => response.status).sort();
}

describe('POST /api/users/login throttle under a concurrent burst', () => {
  it('lets at most 10 of 25 simultaneous wrong passwords reach the comparison', async () => {
    const statuses = await burst(25, EMAIL);

    expect(statuses).toEqual([...Array(10).fill(401), ...Array(15).fill(429)]);
    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(429);
  });

  it('caps a burst against an unknown address at the same count', async () => {
    expect(await burst(25, UNKNOWN_EMAIL)).toEqual([
      ...Array(10).fill(401),
      ...Array(15).fill(429),
    ]);
  });
});

describe('POST /api/users/login account key', () => {
  it('shares one count between two spellings the lookup resolves to the same account', async () => {
    expect(await login(DOTTED_CAPITAL_SPELLING, SAMPLE_PW)).toHaveProperty(
      'status',
      200
    );
    await failTimes(5, DOTTED_ACCOUNT);
    await failTimes(5, DOTTED_CAPITAL_SPELLING);

    expect((await login(DOTTED_ACCOUNT, SAMPLE_PW)).status).toBe(429);
  });

  it('counts a sign-in whose password changed mid-check as a failure and keeps the count', async () => {
    const database = holder.db as Knex;
    await failTimes(9, EMAIL);
    await database.raw(
      'CREATE TRIGGER rotate_on_session AFTER INSERT ON access_tokens BEGIN UPDATE users SET password = NEW.token WHERE id = NEW.owner; END'
    );

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(401);

    await database.raw('DROP TRIGGER rotate_on_session');
    await database('users')
      .where({ email: EMAIL })
      .update({ password: bcrypt.hashSync(SAMPLE_PW, 4) });

    expect((await login(EMAIL, SAMPLE_PW)).status).toBe(429);
  });

  it('throttles an unknown address at the same count with the same response as a known one', async () => {
    expect(await failTimes(10, UNKNOWN_EMAIL)).toEqual(Array(10).fill(401));
    expect(await failTimes(10, EMAIL)).toEqual(Array(10).fill(401));

    const unknown = await login(UNKNOWN_EMAIL, WRONG_PW);
    const known = await login(EMAIL, WRONG_PW);

    expect([unknown.status, known.status]).toEqual([429, 429]);
    expect(unknown.headers.get('retry-after')).toBe(
      known.headers.get('retry-after')
    );
    expect(await unknown.json()).toEqual(THROTTLED_BODY);
    expect(await known.json()).toEqual(THROTTLED_BODY);
  });
});
