import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  sendMagicLinkEmail: null as Mock | null,
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));
vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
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
import knex from 'knex';

import UserRouter from './UserRouter';
import ErrorHandler from './middleware/ErrorHandler';

const EMAIL = 'learner@example.com';
const HOST = '127.0.0.1';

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
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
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
  return db;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', 'route-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'route-test-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  holder.sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
  holder.db = await makeDatabase();
  await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: 'hash',
    email_verified: true,
  });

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
  base = `http://${HOST}:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function requestReset(email: string, attempt: number): Promise<Response> {
  return fetch(`${base}/api/users/magic-link`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'x-forwarded-for': `198.51.100.${attempt + 1}`,
    },
    body: JSON.stringify({ email, purpose: 'password_reset' }),
  });
}

const cookieAttributes = (res: Response): string[] =>
  res.headers
    .getSetCookie()
    .map((line) => line.split(';').slice(1).join(';').trim());

describe('a rate-limited password reset', () => {
  it('sends five links when eight requests arrive at once', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const rateLimited = () =>
      info.mock.calls.filter(
        ([key, fields]) =>
          key === 'password_reset.magic_link' &&
          (fields as { outcome: string }).outcome === 'rate_limited'
      );

    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, attempt) => requestReset(EMAIL, attempt))
    );

    expect(answers.map((res) => res.status)).toEqual(Array(8).fill(200));
    await vi.waitFor(() => expect(rateLimited()).toHaveLength(3));
    expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(5);
  });

  it('answers exactly like a reset for an unknown address', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T10:00:00.999Z'));
    const allowed: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      allowed.push((await requestReset(EMAIL, attempt)).status);
    }
    const unknown = await requestReset('nobody@example.com', 5);

    const limited = await requestReset(EMAIL, 6);

    expect(allowed).toEqual([200, 200, 200, 200, 200]);
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(5)
    );
    expect(limited.status).toBe(unknown.status);
    expect(await limited.json()).toEqual(await unknown.json());
    expect(cookieAttributes(limited)).toEqual(cookieAttributes(unknown));
  });
});

const EXPIRED_LINK_STATUS = 400;

function confirmFrom(network: string): Promise<Response> {
  return fetch(`${base}/api/users/magic/confirm`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'x-forwarded-for': network,
    },
    body: JSON.stringify({ token: 'a-link-nobody-was-sent' }),
  });
}

describe('a rate-limited magic link confirm', () => {
  it('answers the first 10 confirms from one network and refuses the 11th', async () => {
    const answered: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      answered.push((await confirmFrom('198.51.100.50')).status);
    }

    const limited = await confirmFrom('198.51.100.50');

    expect(answered).toEqual(Array(10).fill(EXPIRED_LINK_STATUS));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({
      message: 'Too many attempts. Try again in a few minutes.',
    });
  });

  it('still answers another network once one network is limited', async () => {
    for (let attempt = 0; attempt < 11; attempt += 1) {
      await confirmFrom('198.51.100.50');
    }

    const elsewhere = await confirmFrom('203.0.113.80');

    expect(elsewhere.status).toBe(EXPIRED_LINK_STATUS);
  });
});
