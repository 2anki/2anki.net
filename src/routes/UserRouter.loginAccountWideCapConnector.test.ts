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
const SAMPLE_PW = '12345678';
const WRONG_PW = '87654321';
const ACCOUNT_WIDE_LIMIT = 20;
const CONNECTOR_AUTHORIZE = '/mcp/authorize?client_id=connector-1&state=s1';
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

function connectorLogin(secret: string, ip: string) {
  return fetch(`${base}/api/users/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': ip,
      cookie: `mcp_login_return=${encodeURIComponent(CONNECTOR_AUTHORIZE)}`,
    },
    body: JSON.stringify({ email: EMAIL, password: secret }),
  });
}

function setsSessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .some((cookie) => cookie.startsWith('token='));
}

describe('POST /api/users/login account-wide cap on the MCP connector sign-in', () => {
  it('refuses a capped account signing in to authorize a connector', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT, EMAIL);

    const refused = await connectorLogin(SAMPLE_PW, '203.0.113.99');

    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('900');
    expect(setsSessionCookie(refused)).toBe(false);
    expect(await refused.json()).toEqual(THROTTLED);
  });

  it('sends an uncapped connector sign-in back to the authorize screen', async () => {
    await failFromManyNetworks(ACCOUNT_WIDE_LIMIT - 1, EMAIL);

    const signedIn = await connectorLogin(SAMPLE_PW, '203.0.113.99');

    expect(signedIn.status).toBe(200);
    expect(setsSessionCookie(signedIn)).toBe(true);
    expect(await signedIn.json()).toMatchObject({
      redirect: CONNECTOR_AUTHORIZE,
    });
  });
});

describe('POST /api/users/login when the attempt store fails', () => {
  it('refuses the right password with the generic login error and no session', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await holder.db!.schema.dropTable('password_attempts');

    const response = await login(EMAIL, SAMPLE_PW, '203.0.113.99');

    expect(response.status).toBe(400);
    expect(setsSessionCookie(response)).toBe(false);
  });
});
