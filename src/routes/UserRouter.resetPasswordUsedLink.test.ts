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
vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn(async () => []),
}));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';

const SECRET = 'reset-used-link-route-secret';
const OLD_PASSWORD_HASH = 'old-hash';
const NEW_PASSWORD = ['eight', 'or', 'more'].join('-');

const GRANT_TABLES: Array<[string, string, string]> = [
  ['mcp_access_tokens', 'user_id', 'revoked_at'],
  ['mcp_refresh_tokens', 'user_id', 'revoked_at'],
  ['mcp_authorization_codes', 'user_id', 'consumed_at'],
  ['ankify_session_tokens', 'owner', 'revoked_at'],
  ['api_keys', 'user_id', 'revoked_at'],
];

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
    t.boolean('email_verified').defaultTo(true);
    t.boolean('patreon').defaultTo(false);
    t.boolean('disposable_email').defaultTo(false);
    t.string('stripe_customer_id');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.integer('pdf_prints_this_month').defaultTo(0);
    t.timestamp('prints_month_started_at');
    t.timestamp('last_login_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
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
  await db.schema.createTable('email_change_tokens', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('token_hash');
    t.string('new_email');
    t.timestamp('expires_at');
    t.timestamp('consumed_at');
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
  await db.schema.createTable('pause_resume_warning_notices', (t) => {
    t.increments('id');
    t.string('subscription_email');
    t.timestamp('resumes_at');
  });
  for (const [table, ownerColumn, closedColumn] of GRANT_TABLES) {
    await db.schema.createTable(table, (t) => {
      t.increments('id');
      t.integer(ownerColumn);
      t.timestamp(closedColumn);
    });
  }
  return db;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'reset-used-link-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a reset link already marked used', () => {
  it('is refused even while its token still matches and has not expired', async () => {
    const [owner] = await holder.db!('users').insert({
      name: 'Learner',
      email: 'learner@example.com',
      password: OLD_PASSWORD_HASH,
    });
    const resetToken = crypto.randomBytes(64).toString('hex');
    await holder.db!('users')
      .where({ id: owner })
      .update({
        reset_token: resetToken,
        reset_token_expires_at: holder.db!.raw("datetime('now', '+1 day')"),
        reset_token_used_at: holder.db!.raw("datetime('now', '-1 minute')"),
      });
    const session = jwt.sign({ userId: owner }, SECRET, {
      jwtid: crypto.randomUUID(),
    });
    await holder.db!('access_tokens').insert({ token: session, owner });
    for (const [table, ownerColumn] of GRANT_TABLES) {
      await holder.db!(table).insert({ [ownerColumn]: owner });
    }

    const res = await fetch(`${base}/api/users/new-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reset_token: resetToken, password: NEW_PASSWORD }),
    });

    expect(res.status).toBe(400);
    expect(
      (await holder.db!('users').where({ id: owner }).first('password'))
        .password
    ).toBe(OLD_PASSWORD_HASH);
    expect(
      await holder.db!('access_tokens').where({ owner }).count('* as n')
    ).toEqual([{ n: 1 }]);
    for (const [table, ownerColumn, closedColumn] of GRANT_TABLES) {
      const open = await holder.db!(table)
        .where({ [ownerColumn]: owner })
        .whereNull(closedColumn)
        .count('* as n');
      expect({ table, open }).toEqual({ table, open: [{ n: 1 }] });
    }
  });
});
