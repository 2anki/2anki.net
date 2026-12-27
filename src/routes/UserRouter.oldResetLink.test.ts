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

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import knex from 'knex';

import UserRouter from './UserRouter';
import hmacToken from '../lib/misc/hmacToken';

const EMAIL = 'learner@example.com';
const ORIGINAL_HASH = 'hash';

let server: http.Server;
let base: string;
let userId: number;

beforeEach(async () => {
  vi.stubEnv('SECRET', 'route-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'route-test-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  holder.db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await holder.db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('name');
    t.string('email');
    t.string('password');
    t.boolean('email_verified');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
  });
  await holder.db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
  });
  for (const [table, ownerColumn, closedColumn] of [
    ['mcp_access_tokens', 'user_id', 'revoked_at'],
    ['mcp_refresh_tokens', 'user_id', 'revoked_at'],
    ['mcp_authorization_codes', 'user_id', 'consumed_at'],
    ['email_change_tokens', 'user_id', 'consumed_at'],
    ['ankify_session_tokens', 'owner', 'revoked_at'],
    ['api_keys', 'user_id', 'revoked_at'],
    ['magic_tokens', 'owner', 'used_at'],
  ]) {
    await holder.db!.schema.createTable(table, (t) => {
      t.increments('id');
      t.integer(ownerColumn);
      t.timestamp(closedColumn);
    });
  }
  [userId] = await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: ORIGINAL_HASH,
    email_verified: true,
  });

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
});

describe('a reset token in the 128-hex format the removed forgot-password route mailed', () => {
  it('still sets a new password and spends the token', async () => {
    const oldFormatToken = crypto.randomBytes(64).toString('hex');
    await holder.db!('users')
      .where({ id: userId })
      .update({
        reset_token: hmacToken(oldFormatToken),
        reset_token_expires_at: holder.db!.raw("datetime('now', '+1 day')"),
      });

    const res = await fetch(`${base}/api/users/new-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reset_token: oldFormatToken,
        password: ['eight', 'or', 'more'].join('-'),
      }),
    });
    const user = await holder.db!('users').where({ id: userId }).first();

    expect(oldFormatToken).toHaveLength(128);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'ok' });
    expect(user.reset_token).toBeNull();
    expect(user.password).not.toBe(ORIGINAL_HASH);
  });
});
