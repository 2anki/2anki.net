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
import hmacToken from '../lib/misc/hmacToken';

const SECRET = 'end-sessions-route-secret';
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

async function addAccount(email: string): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Learner',
    email,
    password: 'hash',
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
    await holder.db!(table).insert({ [ownerColumn]: owner });
  }
}

async function pendingEmailChange(owner: number, newEmail: string) {
  const raw = crypto.randomBytes(32).toString('hex');
  await holder.db!('email_change_tokens').insert({
    user_id: owner,
    token_hash: hmacToken(raw),
    new_email: newEmail,
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
  });
  return raw;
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

async function pendingResetToken(owner: number): Promise<string> {
  const resetToken = crypto.randomBytes(64).toString('hex');
  await holder.db!('users')
    .where({ id: owner })
    .update({
      reset_token: hmacToken(resetToken),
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

async function openEmailChanges(owner: number): Promise<number> {
  const rows = await holder.db!('email_change_tokens')
    .where({ user_id: owner })
    .whereNull('consumed_at');
  return rows.length;
}

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'end-sessions-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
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

const post = (path: string, body: unknown, cookie = '') =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });

const signedIn = async (cookie: string) =>
  (
    await fetch(`${base}/api/users/me/plan-unlock`, {
      headers: { cookie },
    })
  ).status;

const setNewPassword = (resetToken: string) =>
  post('/api/users/new-password', {
    reset_token: resetToken,
    password: NEW_PASSWORD,
  });

async function resetPassword(owner: number) {
  return setNewPassword(await pendingResetToken(owner));
}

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

describe('ending every way into an account', () => {
  it('a password reset ends the connector grants and pending email changes along with the sessions', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    await connectEverything(owner);
    await pendingEmailChange(owner, 'elsewhere@example.com');

    const res = await resetPassword(owner);

    expect(res.status).toBe(200);
    expect(await signedIn(session)).toBe(401);
    expect(await openGrants(owner)).toEqual([]);
    expect(await openEmailChanges(owner)).toBe(0);
  });

  it('log out everywhere ends the connector grants and pending email changes along with the sessions', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const otherDevice = await sessionFor(owner);
    await connectEverything(owner);
    await pendingEmailChange(owner, 'elsewhere@example.com');

    const res = await post('/api/users/logout-everywhere', {}, session);

    expect(res.status).toBe(200);
    expect(await signedIn(otherDevice)).toBe(401);
    expect(await openGrants(owner)).toEqual([]);
    expect(await openEmailChanges(owner)).toBe(0);
  });

  it('log out everywhere spends a sign-in link sent before it', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const link = await unusedMagicLink(owner);

    await post('/api/users/logout-everywhere', {}, session);

    expect(await openMagicLink(link)).toBe(400);
  });

  it('log out everywhere ends a password reset started before it', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const resetToken = await pendingResetToken(owner);

    await post('/api/users/logout-everywhere', {}, session);

    expect((await setNewPassword(resetToken)).status).toBe(400);
  });

  it('a password reset spends a sign-in link sent before it', async () => {
    const owner = await addAccount('learner@example.com');
    const link = await unusedMagicLink(owner);

    const res = await resetPassword(owner);

    expect(res.status).toBe(200);
    expect(await openMagicLink(link)).toBe(400);
  });

  it('confirming an email change ends the connector grants along with the sessions', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    await connectEverything(owner);
    const token = await pendingEmailChange(owner, 'moved@example.com');

    const res = await post('/api/users/email-change/confirm', { token });

    expect(res.status).toBe(200);
    expect(await signedIn(session)).toBe(401);
    expect(await openGrants(owner)).toEqual([]);
  });

  it('a plain log out ends only that session and leaves the connector connected', async () => {
    const owner = await addAccount('learner@example.com');
    const session = await sessionFor(owner);
    const otherDevice = await sessionFor(owner);
    await connectEverything(owner);
    const link = await unusedMagicLink(owner);

    const res = await post('/api/users/logout', {}, session);

    expect(res.status).toBe(200);
    expect(await signedIn(session)).toBe(401);
    expect(await signedIn(otherDevice)).toBe(200);
    expect(await openGrants(owner)).toEqual(GRANT_TABLES.map(([t]) => t));
    expect(await openMagicLink(link)).toBe(200);
  });

  it('leaves another account that did nothing signed in and connected', async () => {
    const owner = await addAccount('learner@example.com');
    await sessionFor(owner);
    await connectEverything(owner);
    const bystander = await addAccount('bystander@example.com');
    const bystanderSession = await sessionFor(bystander);
    await connectEverything(bystander);
    await pendingEmailChange(bystander, 'bystander-new@example.com');
    const bystanderLink = await unusedMagicLink(bystander);

    await resetPassword(owner);
    await post('/api/users/logout-everywhere', {}, await sessionFor(owner));

    expect(await signedIn(bystanderSession)).toBe(200);
    expect(await openGrants(bystander)).toEqual(GRANT_TABLES.map(([t]) => t));
    expect(await openEmailChanges(bystander)).toBe(1);
    expect(await openMagicLink(bystanderLink)).toBe(200);
  });
});
