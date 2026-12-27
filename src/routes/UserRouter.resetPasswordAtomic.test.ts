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
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import hmacToken from '../lib/misc/hmacToken';

const SECRET = 'reset-atomic-route-secret';
const OLD_PASSWORD_HASH = 'old-hash';
const NEW_PASSWORD = ['eight', 'or', 'more'].join('-');
const PASSWORD_COST = 12;

const GRANT_TABLES: Array<[string, string, string]> = [
  ['mcp_access_tokens', 'user_id', 'revoked_at'],
  ['mcp_refresh_tokens', 'user_id', 'revoked_at'],
  ['mcp_authorization_codes', 'user_id', 'consumed_at'],
  ['ankify_session_tokens', 'owner', 'revoked_at'],
  ['api_keys', 'user_id', 'revoked_at'],
];

function createGrantTable(
  db: Knex,
  [table, ownerColumn, closedColumn]: [string, string, string]
) {
  return db.schema.createTable(table, (t) => {
    t.increments('id');
    t.integer(ownerColumn);
    t.timestamp(closedColumn);
  });
}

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
  for (const grantTable of GRANT_TABLES) {
    await createGrantTable(db, grantTable);
  }
  return db;
}

async function addAccount(email: string): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    password: OLD_PASSWORD_HASH,
  });
  return id;
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET, {
    jwtid: crypto.randomUUID(),
  });
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

async function connectEverything(owner: number): Promise<void> {
  for (const [table, ownerColumn] of GRANT_TABLES) {
    if (await holder.db!.schema.hasTable(table)) {
      await holder.db!(table).insert({ [ownerColumn]: owner });
    }
  }
}

async function unusedMagicLink(owner: number): Promise<string> {
  const token = crypto.randomBytes(64).toString('hex');
  await holder.db!('magic_tokens').insert({
    token: hmacToken(token),
    owner,
    purpose: 'login',
    expires_at: new Date(Date.now() + 15 * 60 * 1000),
  });
  return token;
}

async function storeResetToken(owner: number, stored: string): Promise<void> {
  await holder.db!('users')
    .where({ id: owner })
    .update({
      reset_token: stored,
      reset_token_expires_at: holder.db!.raw("datetime('now', '+1 day')"),
    });
}

async function pendingResetToken(owner: number): Promise<string> {
  const resetToken = crypto.randomUUID();
  await storeResetToken(owner, hmacToken(resetToken));
  return resetToken;
}

async function unusedMagicLinkStoredRaw(owner: number): Promise<string> {
  const token = crypto.randomBytes(64).toString('hex');
  await holder.db!('magic_tokens').insert({
    token,
    owner,
    purpose: 'password_reset',
    expires_at: new Date(Date.now() + 15 * 60 * 1000),
  });
  return token;
}

async function pendingResetTokenStoredRaw(owner: number): Promise<string> {
  const resetToken = crypto.randomUUID();
  await holder.db!('users')
    .where({ id: owner })
    .update({
      reset_token: resetToken,
      reset_token_expires_at: holder.db!.raw("datetime('now', '+1 day')"),
    });
  return resetToken;
}

async function openGrants(owner: number): Promise<string[]> {
  const open: string[] = [];
  for (const [table, ownerColumn, closedColumn] of GRANT_TABLES) {
    const row = await holder.db!(table)
      .where({ [ownerColumn]: owner })
      .whereNull(closedColumn)
      .first();
    if (row != null) {
      open.push(table);
    }
  }
  return open;
}

const accountRow = (owner: number) =>
  holder.db!('users')
    .where({ id: owner })
    .first('password', 'reset_token', 'reset_token_used_at');

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'reset-atomic-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  holder.db = await makeDatabase();
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(UserRouter());
  app.use(
    (
      _err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      res.status(500).send({ message: 'failed' });
    }
  );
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

const signedIn = async (cookie: string) =>
  (
    await fetch(`${base}/api/users/me/plan-unlock`, {
      headers: { cookie },
    })
  ).status;

const setNewPassword = (resetToken: string) =>
  fetch(`${base}/api/users/new-password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reset_token: resetToken, password: NEW_PASSWORD }),
  });

const openMagicLink = async (token: string) =>
  (
    await fetch(`${base}/api/users/magic/confirm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ token }),
    })
  ).status;

describe('a password reset changes the password and ends access together', () => {
  it('keeps the old password and a live reset link when ending access fails', async () => {
    await holder.db!.schema.dropTable('api_keys');
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const resetToken = await pendingResetToken(owner);

    const res = await setNewPassword(resetToken);

    expect(res.status).toBe(500);
    expect(await accountRow(owner)).toEqual({
      password: OLD_PASSWORD_HASH,
      reset_token: hmacToken(resetToken),
      reset_token_used_at: null,
    });
    expect(await signedIn(session)).toBe(200);
  });

  it('fails closed without the hashing secret and leaves the account untouched', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const resetToken = await pendingResetToken(owner);
    vi.stubEnv('THE_HASHING_SECRET', undefined);

    const res = await setNewPassword(resetToken);

    vi.stubEnv('THE_HASHING_SECRET', 'reset-atomic-hashing-secret');
    expect(res.status).toBe(500);
    expect(await accountRow(owner)).toEqual({
      password: OLD_PASSWORD_HASH,
      reset_token: hmacToken(resetToken),
      reset_token_used_at: null,
    });
    expect(await signedIn(session)).toBe(200);
  });

  it('lets the owner retry the same link once ending access works again', async () => {
    await holder.db!.schema.dropTable('api_keys');
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const resetToken = await pendingResetToken(owner);
    expect((await setNewPassword(resetToken)).status).toBe(500);
    await createGrantTable(holder.db!, ['api_keys', 'user_id', 'revoked_at']);
    await connectEverything(owner);

    const res = await setNewPassword(resetToken);

    expect(res.status).toBe(200);
    expect(await signedIn(session)).toBe(401);
    expect(await openGrants(owner)).toEqual([]);
  });

  it('ends sessions, connector grants and sign-in links on success', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    await connectEverything(owner);
    const link = await unusedMagicLink(owner);
    const resetToken = await pendingResetToken(owner);

    const res = await setNewPassword(resetToken);

    expect(res.status).toBe(200);
    expect(await signedIn(session)).toBe(401);
    expect(await openGrants(owner)).toEqual([]);
    expect(await openMagicLink(link)).toBe(400);
    const row = await accountRow(owner);
    expect(row.password).not.toBe(OLD_PASSWORD_HASH);
    expect(row.reset_token).toBeNull();
    expect(row.reset_token_used_at).not.toBeNull();
  });

  it('stores a cost-12 hash of the new password without hashing on the main thread', async () => {
    const blockingHash = vi.spyOn(bcrypt, 'hashSync');
    const owner = await addAccount('learner@example.com');
    const resetToken = await pendingResetToken(owner);

    const res = await setNewPassword(resetToken);
    const { password } = await accountRow(owner);

    expect(res.status).toBe(200);
    expect(blockingHash).not.toHaveBeenCalled();
    expect(bcrypt.getRounds(password)).toBe(PASSWORD_COST);
    await expect(bcrypt.compare(NEW_PASSWORD, password)).resolves.toBe(true);
  });

  it('refuses the same reset link a second time', async () => {
    const owner = await addAccount('learner@example.com');
    const resetToken = await pendingResetToken(owner);
    expect((await setNewPassword(resetToken)).status).toBe(200);
    const changedHash = (await accountRow(owner)).password;

    const replay = await setNewPassword(resetToken);

    expect(replay.status).toBe(400);
    expect((await accountRow(owner)).password).toBe(changedHash);
  });

  it('refuses an expired reset link and leaves access in place', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    await connectEverything(owner);
    const link = await unusedMagicLink(owner);
    const resetToken = await pendingResetToken(owner);
    await holder.db!('users')
      .where({ id: owner })
      .update({
        reset_token_expires_at: holder.db!.raw("datetime('now', '-1 hour')"),
      });

    const res = await setNewPassword(resetToken);

    expect(res.status).toBe(400);
    expect((await accountRow(owner)).password).toBe(OLD_PASSWORD_HASH);
    expect(await signedIn(session)).toBe(200);
    expect(await openGrants(owner)).not.toEqual([]);
    expect(await openMagicLink(link)).toBe(200);
  });

  it('refuses a reset token stored raw before the deploy and leaves access in place', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const resetToken = await pendingResetTokenStoredRaw(owner);

    const res = await setNewPassword(resetToken);

    expect(res.status).toBe(400);
    expect(await accountRow(owner)).toEqual({
      password: OLD_PASSWORD_HASH,
      reset_token: resetToken,
      reset_token_used_at: null,
    });
    expect(await signedIn(session)).toBe(200);
  });

  it('refuses a reset link stored raw before the deploy', async () => {
    const owner = await addAccount('learner@example.com');
    const link = await unusedMagicLinkStoredRaw(owner);

    expect(await openMagicLink(link)).toBe(400);
    expect((await accountRow(owner)).reset_token).toBeNull();
  });

  it('issues a reset link from a magic link and stores only its hash', async () => {
    const owner = await addAccount('learner@example.com');
    const link = crypto.randomBytes(64).toString('hex');
    await holder.db!('magic_tokens').insert({
      token: hmacToken(link),
      owner,
      purpose: 'password_reset',
      expires_at: new Date(Date.now() + 15 * 60 * 1000),
    });
    const confirmed = await fetch(`${base}/api/users/magic/confirm`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      body: JSON.stringify({ token: link }),
    });
    const { reset_token: resetToken } = await confirmed.json();
    const issued = await accountRow(owner);

    expect(confirmed.status).toBe(200);
    expect(issued.reset_token).not.toBe(resetToken);
    expect(issued.reset_token).toBe(hmacToken(resetToken));
  });
});
