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
import UsersRepository from '../data_layer/UsersRepository';
import { MagicTokenRepository } from '../data_layer/MagicTokenRepository';
import { SubscriptionRecoveryNotificationsRepository } from '../data_layer/SubscriptionRecoveryNotificationsRepository';
import { UnprovenPlanAccountsRepository } from '../data_layer/UnprovenPlanAccountsRepository';
import { lockedOutAccountId } from '../lib/subscriptions/payerAddressProof';
import { newMagicLinkToken } from '../services/UsersService';
import { SendConfirmEmailFollowUpsUseCase } from '../usecases/ops/SendConfirmEmailFollowUpsUseCase';
import { confirmEmailNoticeKey } from '../usecases/ops/SendConfirmEmailNoticesUseCase';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import {
  __resetAppleJwksCacheForTests,
  __resetMicrosoftJwksCacheForTests,
} from '../services/AuthenticationService';

const SECRET = 'plan-unlock-providers-secret';
const APPLE_CLIENT_ID = 'com.2anki.web';
const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const MICROSOFT_CLIENT_ID = 'microsoft-client';
const MICROSOFT_TOKEN_URL =
  'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const KID = 'plan-unlock-providers-key';
const PAYER = 'payer@example.com';
const RELAY = 'x7k2abc@privaterelay.appleid.com';
const OTHER_ADDRESS = 'payer.work@example.org';
const PLAN_STARTED = '2026-02-01 00:00:00';
const SIGNED_UP_AFTER = '2026-03-01 00:00:00';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = publicKey.export({ format: 'jwk' });
const appleClientKey = crypto.generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});

const signIdToken = (claims: Record<string, unknown>) =>
  jwt.sign(claims, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    algorithm: 'RS256',
    header: { alg: 'RS256', kid: KID },
  });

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
    t.boolean('ankify_access').defaultTo(false);
    t.boolean('disposable_email').defaultTo(false);
    t.string('signup_origin');
    t.text('signup_attribution');
    t.string('stripe_customer_id');
    t.string('reset_token');
    t.timestamp('reset_token_expires_at');
    t.timestamp('reset_token_used_at');
    t.integer('cards_used_this_month').defaultTo(0);
    t.timestamp('cards_month_started_at');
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
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.string('token', 128).unique();
    t.integer('owner');
    t.string('purpose', 20);
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('expires_at');
    t.timestamp('used_at').nullable();
  });
  await db.schema.createTable('deleted_user_usage', (t) => {
    t.string('email_sha256').primary();
    t.integer('cards_used_this_month');
    t.timestamp('cards_month_started_at');
    t.integer('pdf_prints_this_month');
    t.timestamp('prints_month_started_at');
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
  ]) {
    await db.schema.createTable(table, (t) => {
      t.increments('id');
      t.integer(ownerColumn);
      t.timestamp(closedColumn);
    });
  }
  await db.schema.createTable('subscription_recovery_notifications', (t) => {
    t.string('email_hash');
    t.timestamp('notified_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('pause_resume_warning_notices', (t) => {
    t.string('subscription_email');
  });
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

const joinCookies = (...pairs: string[]) =>
  pairs.filter((pair) => pair !== '').join('; ');

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', SECRET);
  vi.stubEnv('THE_HASHING_SECRET', 'plan-unlock-providers-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('GOOGLE_CLIENT_ID', '');
  vi.stubEnv('MICROSOFT_CLIENT_ID', MICROSOFT_CLIENT_ID);
  vi.stubEnv('MICROSOFT_CLIENT_SECRET', 'microsoft-secret');
  vi.stubEnv(
    'MICROSOFT_REDIRECT_URI',
    'https://2anki.net/api/users/auth/microsoft'
  );
  vi.stubEnv('APPLE_CLIENT_ID', APPLE_CLIENT_ID);
  vi.stubEnv('APPLE_TEAM_ID', 'team-1');
  vi.stubEnv('APPLE_KEY_ID', 'key-1');
  vi.stubEnv(
    'APPLE_PRIVATE_KEY_B64',
    Buffer.from(
      appleClientKey.privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64')
  );
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  __resetAppleJwksCacheForTests();
  __resetMicrosoftJwksCacheForTests();
  holder.sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
  (instrumentedAxios.get as Mock).mockReset().mockResolvedValue({
    data: {
      keys: [{ kid: KID, kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e }],
    },
  });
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

const get = (path: string, cookie = '') =>
  fetch(`${base}${path}`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0' },
    redirect: 'manual',
  });

const planUnlock = async (cookie: string) => {
  const res = await get('/api/users/me/plan-unlock', cookie);
  return { status: res.status, body: await res.json() };
};

const LOCKED_FOR_PAYER = {
  status: 200,
  body: {
    locked: true,
    email: PAYER,
    methods: ['email', 'apple', 'microsoft'],
  },
};

function answerTokenExchange(url: string, idToken: string) {
  (instrumentedAxios.post as Mock)
    .mockReset()
    .mockImplementation(async (_label: string, target: string) => {
      if (target === url) {
        return { data: { id_token: idToken } };
      }
      throw new Error(`unexpected POST ${target}`);
    });
}

async function signInWithAppleAs(email: string, cookie: string) {
  answerTokenExchange(
    APPLE_TOKEN_URL,
    signIdToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_CLIENT_ID,
      sub: `apple-sub-${email}`,
      email,
      email_verified: true,
    })
  );
  const init = await get('/api/users/auth/apple/init', cookie);
  const state =
    new URL(init.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const stateCookie = cookiePair(
    init.headers.getSetCookie(),
    'apple_login_state'
  );
  const callback = await fetch(`${base}/auth/apple/callback`, {
    method: 'POST',
    headers: {
      cookie: joinCookies(cookie, stateCookie),
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0',
    },
    body: new URLSearchParams({ code: 'provider-code', state }).toString(),
    redirect: 'manual',
  });
  return cookiePair(callback.headers.getSetCookie(), 'token');
}

async function signInWithMicrosoftAs(email: string, cookie: string) {
  answerTokenExchange(
    MICROSOFT_TOKEN_URL,
    signIdToken({
      iss: 'https://login.microsoftonline.com/tenant-1/v2.0',
      aud: MICROSOFT_CLIENT_ID,
      sub: `microsoft-sub-${email}`,
      email,
      email_verified: true,
      name: 'Payer',
    })
  );
  const init = await get('/api/users/auth/microsoft/init', cookie);
  const state =
    new URL(init.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const stateCookie = cookiePair(
    init.headers.getSetCookie(),
    'microsoft_login_state'
  );
  const callback = await get(
    `/api/users/auth/microsoft?code=provider-code&state=${encodeURIComponent(state)}`,
    joinCookies(cookie, stateCookie)
  );
  return cookiePair(callback.headers.getSetCookie(), 'token');
}

async function userIdFor(email: string): Promise<number | undefined> {
  const row = await holder.db!('users').where({ email }).first();
  return row?.id;
}

describe('a locked-out payer who signs in with a provider on another address', () => {
  it('keeps the plan locked when Apple hands back a private relay address', async () => {
    await addPlan(PAYER);
    const payer = await addAccount(PAYER, false);
    const before = await sessionFor(payer);

    const relaySession = await signInWithAppleAs(RELAY, before);

    expect(relaySession).toMatch(/^token=.+/);
    expect(await userIdFor(RELAY)).toEqual(expect.any(Number));
    expect(await userIdFor(RELAY)).not.toBe(payer);
    await expect(planUnlock(before)).resolves.toEqual(LOCKED_FOR_PAYER);
  });

  it('keeps the plan locked when Microsoft verifies a different address', async () => {
    await addPlan(PAYER);
    const payer = await addAccount(PAYER, false);
    const before = await sessionFor(payer);

    const otherSession = await signInWithMicrosoftAs(OTHER_ADDRESS, before);

    expect(otherSession).toMatch(/^token=.+/);
    expect(await userIdFor(OTHER_ADDRESS)).not.toBe(payer);
    await expect(planUnlock(before)).resolves.toEqual(LOCKED_FOR_PAYER);
  });
});

describe('a locked-out payer who confirms with an emailed sign-in link', () => {
  it('unlocks the plan once the link is opened in the same browser', async () => {
    await addPlan(PAYER);
    const owner = await addAccount(PAYER, false);
    const before = await sessionFor(owner);

    const requested = await fetch(`${base}/api/users/magic-link`, {
      method: 'POST',
      headers: {
        cookie: before,
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
        'user-agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({
        email: PAYER,
        purpose: 'login',
        redirect: '/account',
      }),
    });
    expect(requested.status).toBe(200);
    await vi.waitFor(() =>
      expect(holder.sendMagicLinkEmail).toHaveBeenCalledTimes(1)
    );
    const [, linkToken] = holder.sendMagicLinkEmail!.mock.calls[0];
    const binding = requested.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');

    const opened = await get(
      `/api/users/magic/${linkToken}`,
      joinCookies(before, binding)
    );
    expect(opened.status).toBe(200);
    const after = cookiePair(opened.headers.getSetCookie(), 'token');
    expect(after).toMatch(/^token=.+/);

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
});

async function sendFollowUps(): Promise<Map<string, string>> {
  const db = holder.db!;
  const mailed = new Map<string, string>();
  await new SendConfirmEmailFollowUpsUseCase({
    accounts: new UnprovenPlanAccountsRepository(db),
    sent: new SubscriptionRecoveryNotificationsRepository(db),
    emailService: {
      sendConfirmEmailFollowUp: async (to, token) => {
        mailed.set(to, token);
        return true;
      },
    },
    lockedOutAccountId: (email) => lockedOutAccountId(db, email),
    signInLinks: new MagicTokenRepository(db),
    lock: {
      runExclusively: async (_key, fn) => {
        await fn();
        return true;
      },
    },
    newToken: newMagicLinkToken,
    now: () => new Date(),
  }).execute(false);
  return mailed;
}

async function addLockedPayerWhoGotTheFirstNotice(
  email: string
): Promise<number> {
  await addPlan(email);
  const owner = await addAccount(email, false);
  await holder.db!('subscription_recovery_notifications').insert({
    email_hash: confirmEmailNoticeKey(email),
  });
  return owner;
}

const confirmLink = (token: string, cookie = '') =>
  fetch(`${base}/api/users/magic/confirm`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'user-agent': 'Mozilla/5.0',
    },
    body: JSON.stringify({ token, redirect: '/upload' }),
  });

const ownerOf = async (session: string) => {
  const locals = await get('/api/users/debug/locals', session);
  return (await locals.json()).locals.owner;
};

describe('a locked-out payer who opens the confirm email follow-up link', () => {
  it('signs in, confirms the address and unlocks the plan from a browser that never asked for a link', async () => {
    const owner = await addLockedPayerWhoGotTheFirstNotice(PAYER);
    const token = (await sendFollowUps()).get(PAYER)!;

    const opened = await get(`/api/users/magic/${token}`);
    expect(opened.status).toBe(428);

    const confirmed = await confirmLink(token);
    expect(confirmed.status).toBe(200);
    const session = cookiePair(confirmed.headers.getSetCookie(), 'token');
    expect(session).toMatch(/^token=.+/);
    expect(await ownerOf(session)).toBe(owner);
    await expect(planUnlock(session)).resolves.toEqual({
      status: 200,
      body: { locked: false },
    });
  });

  it('signs in only the account it was sent for, even from a browser signed in as someone else', async () => {
    const payer = await addLockedPayerWhoGotTheFirstNotice(PAYER);
    const other = await addLockedPayerWhoGotTheFirstNotice(OTHER_ADDRESS);
    const mailed = await sendFollowUps();
    const otherSession = await sessionFor(other);

    const confirmed = await confirmLink(mailed.get(PAYER)!, otherSession);

    const session = cookiePair(confirmed.headers.getSetCookie(), 'token');
    expect(await ownerOf(session)).toBe(payer);
    const otherAccount = await holder.db!('users').where({ id: other }).first();
    expect(Boolean(otherAccount.email_verified)).toBe(false);
    await expect(planUnlock(otherSession)).resolves.toMatchObject({
      body: { locked: true, email: OTHER_ADDRESS },
    });
  });

  it('works once', async () => {
    await addLockedPayerWhoGotTheFirstNotice(PAYER);
    const token = (await sendFollowUps()).get(PAYER)!;
    await confirmLink(token);

    const again = await confirmLink(token);

    expect(again.status).toBe(400);
    expect(cookiePair(again.headers.getSetCookie(), 'token')).toBe('');
  });

  it('is refused once the account has moved to another address', async () => {
    const owner = await addLockedPayerWhoGotTheFirstNotice(PAYER);
    const token = (await sendFollowUps()).get(PAYER)!;
    await new UsersRepository(holder.db!).changeEmailAndRelinkSubscriptions(
      PAYER,
      'moved@example.com'
    );

    const confirmed = await confirmLink(token);

    expect(confirmed.status).toBe(400);
    expect(cookiePair(confirmed.headers.getSetCookie(), 'token')).toBe('');
    const account = await holder.db!('users').where({ id: owner }).first();
    expect(Boolean(account.email_verified)).toBe(false);
  });
});
