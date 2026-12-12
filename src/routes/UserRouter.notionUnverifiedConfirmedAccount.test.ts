import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
}));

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

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import knex from 'knex';

import UserRouter from './UserRouter';
import NotionRouter from './NotionRouter';
import ErrorHandler from './middleware/ErrorHandler';
import instrumentedAxios from '../services/observability/instrumentedAxios';

const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';
const EMAIL = 'learner@example.com';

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
    t.string('token_type');
    t.string('bot_id');
    t.string('workspace_name');
    t.string('workspace_icon');
    t.string('workspace_id');
    t.text('notion_owner');
    t.timestamp('invalidated_at');
    t.timestamp('reconnect_email_sent_at');
  });
  for (const table of ['mcp_access_tokens', 'mcp_refresh_tokens']) {
    await db.schema.createTable(table, (t) => {
      t.integer('user_id');
      t.timestamp('revoked_at');
    });
  }
  for (const table of ['mcp_authorization_codes', 'email_change_tokens']) {
    await db.schema.createTable(table, (t) => {
      t.integer('user_id');
      t.timestamp('consumed_at');
    });
  }
  await db.schema.createTable('user_visible_errors', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('surface');
    t.string('code');
    t.text('context');
    t.timestamp('occurred_at').defaultTo(db.fn.now());
  });
  return db;
}

const cookiePair = (setCookies: string[], name: string) =>
  (setCookies.find((c) => c.startsWith(`${name}=`)) ?? '').split(';')[0];

const setsSession = (res: Response) =>
  res.headers.getSetCookie().some((c) => /^token=[^;]+/.test(c));

let server: http.Server;
let base: string;
let userId: number;

beforeEach(async () => {
  vi.stubEnv('SECRET', 'route-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'route-test-hashing-secret');
  vi.stubEnv('NOTION_CLIENT_ID', 'notion-client');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'notion-secret');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  (instrumentedAxios.post as Mock).mockReset();
  (instrumentedAxios.get as Mock).mockReset();
  (instrumentedAxios.post as Mock).mockImplementation(async (_l, url) => {
    if (url === NOTION_TOKEN_URL) {
      return {
        data: {
          access_token: 'notion-access',
          token_type: 'bearer',
          bot_id: 'bot-1',
          workspace_name: 'Workspace',
          workspace_id: 'ws-1',
          owner: {
            user: {
              name: 'Learner',
              person: { email: EMAIL, email_verified: false },
            },
          },
        },
      };
    }
    throw new Error(`unexpected POST ${url}`);
  });

  holder.db = await makeDatabase();
  [userId] = await holder.db('users').insert({
    name: 'Learner',
    email: EMAIL,
    password: 'hash',
    email_verified: true,
  });

  const app = express();
  app.use(cookieParser());
  app.use(UserRouter());
  app.use(NotionRouter());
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
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await holder.db?.destroy();
  vi.unstubAllEnvs();
});

const get = (path: string, cookie: string) =>
  fetch(`${base}${path}`, {
    headers: { cookie, 'user-agent': 'Mozilla/5.0' },
    redirect: 'manual',
  });

async function signInWithNotion() {
  const init = await get('/api/users/auth/notion/init', '');
  const state =
    new URL(init.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const stateCookie = cookiePair(
    init.headers.getSetCookie(),
    'notion_login_state'
  );
  return get(
    `/api/users/auth/notion?code=provider-code&state=${encodeURIComponent(state)}`,
    stateCookie
  );
}

describe('a Notion sign-in into a confirmed account when Notion has not verified the address', () => {
  it('refuses the sign-in, points to the email link and opens no session', async () => {
    const res = await signInWithNotion();

    expect(res.headers.get('location')).toBe(
      '/login?error=notion_email_unverified'
    );
    expect(setsSession(res)).toBe(false);
    expect(await holder.db!('access_tokens').pluck('token')).toEqual([]);
    expect(await holder.db!('notion_tokens').select('*')).toEqual([]);
    const user = await holder.db!('users')
      .where({ id: userId })
      .first('email_verified', 'password');
    expect({ ...user, email_verified: Boolean(user.email_verified) }).toEqual({
      email_verified: true,
      password: 'hash',
    });
  });
});
