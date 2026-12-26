import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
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
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import UserRouter from './UserRouter';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import {
  __resetAppleJwksCacheForTests,
  __resetGoogleJwksCacheForTests,
  __resetMicrosoftJwksCacheForTests,
} from '../services/AuthenticationService';

const KID = 'new-account-password-key';
const NEW_EMAIL = 'new.learner@example.com';
const PASSWORD_COST = 12;
const GOOGLE_CLIENT_ID = 'google-client';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MICROSOFT_CLIENT_ID = 'microsoft-client';
const MICROSOFT_TOKEN_URL =
  'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const APPLE_CLIENT_ID = 'com.2anki.web';
const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
const APPLE_NATIVE_CLIENT_ID = 'com.2anki.app';
const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';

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

const tokenResponses: Record<string, () => Record<string, unknown>> = {
  [GOOGLE_TOKEN_URL]: () => ({
    id_token: signIdToken({
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: 'google-sub-new',
      email: NEW_EMAIL,
      email_verified: true,
      name: 'New Learner',
    }),
  }),
  [MICROSOFT_TOKEN_URL]: () => ({
    id_token: signIdToken({
      iss: 'https://login.microsoftonline.com/tenant-1/v2.0',
      aud: MICROSOFT_CLIENT_ID,
      sub: 'microsoft-sub-new',
      email: NEW_EMAIL,
      email_verified: true,
      name: 'New Learner',
    }),
  }),
  [APPLE_TOKEN_URL]: () => ({
    id_token: signIdToken({
      iss: 'https://appleid.apple.com',
      aud: APPLE_CLIENT_ID,
      sub: 'apple-sub-new',
      email: NEW_EMAIL,
      email_verified: true,
    }),
  }),
  [NOTION_TOKEN_URL]: () => ({
    access_token: 'notion-access',
    token_type: 'bearer',
    bot_id: 'bot-1',
    workspace_name: 'Workspace',
    workspace_id: 'ws-1',
    owner: {
      user: {
        name: 'New Learner',
        person: { email: NEW_EMAIL, email_verified: true },
      },
    },
  }),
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
    t.string('token_type');
    t.string('bot_id');
    t.string('workspace_name');
    t.string('workspace_icon');
    t.string('workspace_id');
    t.text('notion_owner');
    t.timestamp('invalidated_at');
    t.timestamp('reconnect_email_sent_at');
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
  await db.schema.createTable('magic_tokens', (t) => {
    t.increments('id');
    t.integer('owner');
    t.timestamp('used_at');
  });
  await db.schema.createTable('user_visible_errors', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('surface');
    t.string('code');
    t.text('context');
    t.timestamp('occurred_at').defaultTo(db.fn.now());
  });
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

const cookiePair = (setCookies: string[], name: string) =>
  (setCookies.find((c) => c.startsWith(`${name}=`)) ?? '').split(';')[0];

let server: http.Server;
let base: string;

beforeEach(async () => {
  vi.stubEnv('SECRET', 'new-account-password-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'new-account-password-hashing-secret');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('GOOGLE_CLIENT_ID', GOOGLE_CLIENT_ID);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-secret');
  vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://2anki.net/api/users/auth/google');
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
  vi.stubEnv('NOTION_CLIENT_ID', 'notion-client');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'notion-secret');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  __resetAppleJwksCacheForTests();
  __resetGoogleJwksCacheForTests();
  __resetMicrosoftJwksCacheForTests();
  (instrumentedAxios.get as Mock).mockReset().mockResolvedValue({
    data: {
      keys: [{ kid: KID, kty: publicJwk.kty, n: publicJwk.n, e: publicJwk.e }],
    },
  });
  (instrumentedAxios.post as Mock)
    .mockReset()
    .mockImplementation(async (_label: string, target: string) => {
      const respond = tokenResponses[target];
      if (respond == null) {
        throw new Error(`unexpected POST ${target}`);
      }
      return { data: respond() };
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

async function startSignIn(init: string, stateCookieName: string) {
  const res = await get(init);
  const state =
    new URL(res.headers.get('location') ?? '').searchParams.get('state') ?? '';
  return {
    state,
    cookie: cookiePair(res.headers.getSetCookie(), stateCookieName),
  };
}

function finishWithRedirect(callback: string) {
  return async (state: string, cookie: string) =>
    get(
      `${callback}?code=provider-code&state=${encodeURIComponent(state)}`,
      cookie
    );
}

async function finishApple(state: string, cookie: string) {
  return fetch(`${base}/auth/apple/callback`, {
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0',
    },
    body: new URLSearchParams({ code: 'provider-code', state }).toString(),
    redirect: 'manual',
  });
}

describe.each([
  {
    provider: 'Google',
    init: '/api/users/auth/google/init',
    stateCookie: 'google_login_state',
    finish: finishWithRedirect('/api/users/auth/google'),
  },
  {
    provider: 'Microsoft',
    init: '/api/users/auth/microsoft/init',
    stateCookie: 'microsoft_login_state',
    finish: finishWithRedirect('/api/users/auth/microsoft'),
  },
  {
    provider: 'Apple',
    init: '/api/users/auth/apple/init',
    stateCookie: 'apple_login_state',
    finish: finishApple,
  },
  {
    provider: 'Notion',
    init: '/api/users/auth/notion/init',
    stateCookie: 'notion_login_state',
    finish: finishWithRedirect('/api/users/auth/notion'),
  },
])(
  'a $provider sign-in that creates the account',
  ({ init, stateCookie, finish }) => {
    it('stores a cost-12 placeholder hash without hashing on the main thread', async () => {
      const blockingHash = vi.spyOn(bcrypt, 'hashSync');
      const { state, cookie } = await startSignIn(init, stateCookie);

      const done = await finish(state, cookie);
      const created = await holder.db!('users')
        .where({ email: NEW_EMAIL })
        .first('password');

      expect(cookiePair(done.headers.getSetCookie(), 'token')).toMatch(
        /^token=.+/
      );
      expect(blockingHash).not.toHaveBeenCalled();
      expect(bcrypt.getRounds(created.password)).toBe(PASSWORD_COST);
    });
  }
);

describe('a native Apple sign-in from the app that creates the account', () => {
  it('stores a cost-12 placeholder hash without hashing on the main thread', async () => {
    vi.stubEnv('APPLE_NATIVE_CLIENT_ID', APPLE_NATIVE_CLIENT_ID);
    const blockingHash = vi.spyOn(bcrypt, 'hashSync');

    const res = await fetch(`${base}/auth/apple/native`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identityToken: signIdToken({
          iss: 'https://appleid.apple.com',
          aud: APPLE_NATIVE_CLIENT_ID,
          sub: 'apple-native-sub-new',
          email: NEW_EMAIL,
          email_verified: true,
        }),
      }),
    });
    const created = await holder.db!('users')
      .where({ email: NEW_EMAIL })
      .first('password');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(blockingHash).not.toHaveBeenCalled();
    expect(bcrypt.getRounds(created.password)).toBe(PASSWORD_COST);
  });
});
