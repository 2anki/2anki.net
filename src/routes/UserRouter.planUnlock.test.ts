import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn(() => ({})),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../services/observability/instrumentedAxios', () => ({
  default: { post: vi.fn(), get: vi.fn() },
}));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import { __resetGoogleJwksCacheForTests } from '../services/AuthenticationService';

const SECRET = 'plan-unlock-route-secret';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CLIENT_ID = 'google-client';
const KID = 'plan-unlock-test-key';
const PAYER = 'payer@example.com';
const OTHER_PAYER = 'other-payer@example.com';
const PLAN_STARTED = '2026-02-01 00:00:00';
const SIGNED_UP_AFTER = '2026-03-01 00:00:00';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = publicKey.export({ format: 'jwk' });

const googleIdToken = (email: string) =>
  jwt.sign(
    {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: `google-sub-${email}`,
      email,
      email_verified: true,
      name: 'Payer',
    },
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { algorithm: 'RS256', header: { alg: 'RS256', kid: KID } }
  );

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
    t.boolean('email_verified').defaultTo(false);
    t.boolean('patreon').defaultTo(false);
    t.string('stripe_customer_id');
    t.integer('pdf_prints_this_month').defaultTo(0);
    t.timestamp('prints_month_started_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('last_login_at');
  });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('oauth_identities', (t) => {
    t.increments('id');
    t.string('provider');
    t.string('subject');
    t.integer('user_id');
    t.string('refresh_token');
    t.unique(['provider', 'subject']);
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.increments('id');
    t.integer('owner').unique();
    t.string('token');
  });
  await db.schema.createTable('subscriptions', (t) => {
    t.increments('id');
    t.string('email');
    t.string('linked_email');
    t.boolean('active').defaultTo(false);
    t.text('payload');
    t.timestamp('created_at');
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
    await db.schema.createTable(table, (t) => {
      t.increments('id');
      t.integer(ownerColumn);
      t.timestamp(closedColumn);
    });
  }
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
    t.string('stripe_payment_intent_id');
  });
  return db;
}

async function addAccount(email: string, verified: boolean): Promise<number> {
  const [id] = await holder.db!('users').insert({
    name: 'Payer',
    email,
    password: 'hash',
    email_verified: verified,
    created_at: SIGNED_UP_AFTER,
  });
  return id;
}

async function addPlan(email: string): Promise<void> {
  await holder.db!('subscriptions').insert({
    email,
    active: true,
    created_at: PLAN_STARTED,
    payload: JSON.stringify({ id: 'sub_1', status: 'active', metadata: {} }),
  });
}

async function sessionFor(owner: number): Promise<string> {
  const token = jwt.sign({ userId: owner }, SECRET);
  await holder.db!('access_tokens').insert({ token, owner });
  return `token=${token}`;
}

const cookiePair = (setCookies: string[], name: string) =>
  (setCookies.find((c) => c.startsWith(`${name}=`)) ?? '').split(';')[0];

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'plan-unlock-hashing-secret');
  vi.stubEnv('GOOGLE_CLIENT_ID', GOOGLE_CLIENT_ID);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-secret');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://2anki.net/api/users/auth/google');
  vi.stubEnv('MICROSOFT_CLIENT_ID', '');
  vi.stubEnv('APPLE_CLIENT_ID', '');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  __resetGoogleJwksCacheForTests();
  (instrumentedAxios.get as Mock).mockReset().mockResolvedValue({
    data: {
      keys: [{ kid: KID, kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e }],
    },
  });
  holder.db = await makeDatabase();
  const app = express();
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

const get = (path: string, cookie = '') =>
  fetch(`${base}${path}`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0' },
    redirect: 'manual',
  });

const planUnlock = async (cookie: string, query = '') => {
  const res = await get(`/api/users/me/plan-unlock${query}`, cookie);
  return { status: res.status, body: await res.json() };
};

async function signInWithGoogleAs(email: string, cookie: string) {
  (instrumentedAxios.post as Mock)
    .mockReset()
    .mockImplementation(async (_label: string, url: string) => {
      if (url === GOOGLE_TOKEN_URL) {
        return { data: { id_token: googleIdToken(email) } };
      }
      throw new Error(`unexpected POST ${url}`);
    });
  const init = await get('/api/users/auth/google/init', cookie);
  const state =
    new URL(init.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const stateCookie = cookiePair(
    init.headers.getSetCookie(),
    'google_login_state'
  );
  const callback = await get(
    `/api/users/auth/google?code=provider-code&state=${encodeURIComponent(state)}`,
    `${cookie}; ${stateCookie}`
  );
  return cookiePair(callback.headers.getSetCookie(), 'token');
}

describe('GET /api/users/me/plan-unlock', () => {
  it('refuses a signed-out visitor', async () => {
    const res = await get('/api/users/me/plan-unlock');

    expect(res.status).toBe(401);
  });

  it('offers a locked-out payer its own address and only the configured ways in', async () => {
    await addPlan(PAYER);
    const cookie = await sessionFor(await addAccount(PAYER, false));

    await expect(planUnlock(cookie)).resolves.toEqual({
      status: 200,
      body: { locked: true, email: PAYER, methods: ['email', 'google'] },
    });
  });

  it('answers a confirmed payer with no prompt', async () => {
    await addPlan(PAYER);
    const cookie = await sessionFor(await addAccount(PAYER, true));

    await expect(planUnlock(cookie)).resolves.toEqual({
      status: 200,
      body: { locked: false },
    });
  });

  it('never tells a caller about a plan on an address it names', async () => {
    await addPlan(OTHER_PAYER);
    await addAccount(OTHER_PAYER, false);
    const cookie = await sessionFor(await addAccount(PAYER, false));

    await expect(
      planUnlock(cookie, `?email=${encodeURIComponent(OTHER_PAYER)}`)
    ).resolves.toEqual({ status: 200, body: { locked: false } });
  });

  it('unlocks the plan once the payer signs in with Google on the same address', async () => {
    await addPlan(PAYER);
    const owner = await addAccount(PAYER, false);
    const before = await sessionFor(owner);

    const after = await signInWithGoogleAs(PAYER, before);

    await expect(planUnlock(after)).resolves.toEqual({
      status: 200,
      body: { locked: false },
    });
    const locals = await get('/api/users/debug/locals', after);
    expect((await locals.json()).locals).toMatchObject({
      owner,
      subscriber: true,
      planSource: 'stripe',
    });
  });

  it('signs the payer out elsewhere and retires the old password, keeping the browser that proved it signed in', async () => {
    await addPlan(PAYER);
    const owner = await addAccount(PAYER, false);
    const before = await sessionFor(owner);

    const after = await signInWithGoogleAs(PAYER, before);

    expect((await get('/api/users/me/plan-unlock', before)).status).toBe(401);
    expect((await get('/api/users/me/plan-unlock', after)).status).toBe(200);
    const { password } = await holder.db!('users')
      .where({ id: owner })
      .select('password')
      .first();
    expect(password).not.toBe('hash');
  });

  it('keeps the plan locked when Google signs in a different address', async () => {
    await addPlan(PAYER);
    const before = await sessionFor(await addAccount(PAYER, false));

    await signInWithGoogleAs('someone-else@example.com', before);

    await expect(planUnlock(before)).resolves.toEqual({
      status: 200,
      body: { locked: true, email: PAYER, methods: ['email', 'google'] },
    });
  });
});
