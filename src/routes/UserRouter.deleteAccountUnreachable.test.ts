import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  send: vi.fn(),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: holder.send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import { emailHash } from '../lib/emailHash';

const SECRET = 'delete-account-unreachable-secret';
const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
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
    t.string('language');
    t.boolean('email_verified').defaultTo(true);
    t.boolean('patreon').defaultTo(false);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('account_deletion_codes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('code_hash');
    t.timestamp('expires_at');
    t.timestamp('used_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('suppression_events', (t) => {
    t.increments('id');
    t.string('email_hash');
    t.string('event_type');
    t.string('sg_event_id').unique();
    t.timestamp('event_at');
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
  await db.schema.createTable('email_opt_outs', (t) => {
    t.string('email_hash').primary();
    t.timestamp('created_at');
  });
  return db;
}

async function sessionForAccount(email: string): Promise<{
  id: number;
  cookie: string;
}> {
  const [id] = await holder.db!('users').insert({ name: 'Learner', email });
  const token = jwt.sign({ userId: id, client: 'web' }, SECRET, {
    expiresIn: '30d',
  });
  await holder.db!('access_tokens').insert({ token, owner: id });
  return { id, cookie: `token=${token}` };
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'delete-account-unreachable-hashing');
  vi.stubEnv('SENDGRID_API_KEY', 'test-key');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  holder.send.mockReset();
  holder.send.mockResolvedValue([{ statusCode: 202 }, {}]);
  holder.db = await makeDatabase();
  const app = express();
  app.set('trust proxy', 1);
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function requestCode(cookie: string) {
  return fetch(`${base}/api/users/delete-account/code`, {
    method: 'POST',
    headers: { ...BROWSER_HEADERS, cookie, 'x-forwarded-for': '198.51.100.20' },
  });
}

async function codesIssuedTo(userId: number): Promise<number> {
  const rows = await holder.db!('account_deletion_codes').where({
    user_id: userId,
  });
  return rows.length;
}

describe('POST /api/users/delete-account/code to an address that cannot receive it', () => {
  it('sends the code to an address that can receive it', async () => {
    const account = await sessionForAccount('learner@example.com');

    const res = await requestCode(account.cookie);

    expect(res.status).toBe(200);
    expect(holder.send).toHaveBeenCalledTimes(1);
    expect(holder.send.mock.calls[0][0]).toMatchObject({
      to: 'learner@example.com',
    });
    expect(await codesIssuedTo(account.id)).toBe(1);
  });

  it('does not report a code sent to a suppressed address', async () => {
    const account = await sessionForAccount('bounced@example.com');
    await holder.db!('suppression_events').insert({
      email_hash: emailHash('bounced@example.com'),
      event_type: 'bounce',
      sg_event_id: 'sg-bounce-1',
      event_at: new Date('2026-12-01T00:00:00Z'),
    });

    const res = await requestCode(account.cookie);

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: 'email_unreachable' });
    expect(holder.send).not.toHaveBeenCalled();
    expect(await codesIssuedTo(account.id)).toBe(0);
  });

  it('does not send a code to an account stored without an email address', async () => {
    const account = await sessionForAccount('legacy-login-name');

    const res = await requestCode(account.cookie);

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: 'email_unreachable' });
    expect(holder.send).not.toHaveBeenCalled();
    expect(await codesIssuedTo(account.id)).toBe(0);
  });
});
