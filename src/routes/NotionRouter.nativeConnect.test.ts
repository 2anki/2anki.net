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

vi.mock('@notionhq/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@notionhq/client')>()),
  Client: class {
    search = vi.fn().mockResolvedValue({
      results: [],
      has_more: false,
      next_cursor: null,
    });
  },
}));

import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import NotionRouter from './NotionRouter';
import ErrorHandler from './middleware/ErrorHandler';
import instrumentedAxios from '../services/observability/instrumentedAxios';

const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';
const DEEP_LINK = 'twoanki://x-callback-url/notion-connected';
const COMPLETE = '/api/notion/native-connect/complete';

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
    t.boolean('email_verified');
    t.boolean('patreon');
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
    t.boolean('active');
    t.text('payload');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.schema.createTable('user_passes', (t) => {
    t.increments('id');
    t.integer('user_id');
    t.string('kind');
    t.timestamp('expires_at');
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token');
    t.string('token_type');
    t.string('bot_id');
    t.string('workspace_name');
    t.string('workspace_icon');
    t.string('workspace_id');
    t.text('notion_owner');
    t.timestamp('invalidated_at');
    t.timestamp('reconnect_email_sent_at');
  });
  await db.schema.createTable('notion_top_level_pages', (t) => {
    t.integer('owner');
    t.string('notion_page_id');
    t.string('title');
    t.text('icon');
    t.string('url');
    t.string('parent_type');
    t.timestamp('last_edited_time');
    t.timestamp('cached_at');
  });
  await db.schema.createTable('ankify_notion_subscriptions', (t) => {
    t.increments('id');
    t.integer('owner');
    t.boolean('enabled');
    t.string('last_error');
    t.timestamp('updated_at');
  });
  await db.schema.createTable('notion_native_connect_attempts', (t) => {
    t.increments('id');
    t.integer('owner').notNullable();
    t.string('state_hash', 64).notNullable().unique();
    t.string('challenge', 43).notNullable();
    t.timestamp('state_used_at');
    t.string('handoff_hash', 64).unique();
    t.text('pending_grant');
    t.integer('failed_completions').notNullable().defaultTo(0);
    t.timestamp('expires_at').notNullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  return db;
}

let server: http.Server;
let base: string;

async function signedInUser(email: string) {
  const [id] = await holder.db!('users').insert({
    name: email,
    email,
    email_verified: true,
    patreon: false,
  });
  const token = jwt.sign({ userId: id }, process.env.SECRET as string, {
    jwtid: crypto.randomUUID(),
  });
  await holder.db!('access_tokens').insert({ owner: id, token });
  return { id: id as number, cookie: `token=${token}` };
}

function appInstall(seed: string) {
  const verifier = `${seed}-verifier-kept-on-the-device`;
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
  return { verifier, challenge };
}

const get = (path: string, cookie = '') =>
  fetch(`${base}${path}`, { headers: { cookie }, redirect: 'manual' });

const postComplete = (cookie: string, body: unknown) =>
  fetch(`${base}${COMPLETE}`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

async function approveInBrowser(appCookie: string, challenge: string) {
  const link = await get(
    `/api/notion/get-notion-link?client=native&challenge=${challenge}`,
    appCookie
  );
  const { link: authorizeUrl } = (await link.json()) as { link: string };
  const state = new URL(authorizeUrl).searchParams.get('state') as string;
  const callback = await get(
    `/api/notion/connect?code=auth-code&state=${encodeURIComponent(state)}`
  );
  const location = callback.headers.get('location') as string;
  return {
    authorizeUrl,
    location,
    handoff: new URL(location).searchParams.get('handoff') as string,
  };
}

const savedOwners = () => holder.db!('notion_tokens').pluck('owner');

beforeEach(async () => {
  vi.stubEnv('SECRET', 'router-test-secret');
  vi.stubEnv('THE_HASHING_SECRET', 'router-test-hashing-secret');
  vi.stubEnv('NOTION_CLIENT_ID', 'client-abc');
  vi.stubEnv('NOTION_CLIENT_SECRET', 'secret-xyz');
  vi.stubEnv('NOTION_REDIRECT_URI', 'https://2anki.net/api/notion/connect');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (instrumentedAxios.post as Mock).mockReset();
  (instrumentedAxios.post as Mock).mockImplementation(
    async (_service: string, url: string) => {
      if (url === NOTION_TOKEN_URL) {
        return {
          data: { access_token: 'notion-token', workspace_name: 'Workspace' },
        };
      }
      throw new Error(`unexpected POST ${url}`);
    }
  );

  holder.db = await makeDatabase();

  const app = express();
  app.use(cookieParser());
  app.use(express.json());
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
  vi.restoreAllMocks();
});

describe('Connect Notion inside the app, over HTTP', () => {
  it('connects the account whose app started, through a browser that is not signed in', async () => {
    const alice = await signedInUser('alice@example.com');
    const install = appInstall('alice');

    const { authorizeUrl, location, handoff } = await approveInBrowser(
      alice.cookie,
      install.challenge
    );
    const completed = await postComplete(alice.cookie, {
      handoff,
      verifier: install.verifier,
    });

    expect(authorizeUrl).toMatch(
      /^https:\/\/api\.notion\.com\/v1\/oauth\/authorize\?/
    );
    expect(location).toBe(`${DEEP_LINK}?handoff=${handoff}`);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toEqual({
      isConnected: true,
      workspace: 'Workspace',
    });
    expect(await savedOwners()).toEqual([alice.id]);
  });

  it('saves nothing at the callback, even for a browser signed in as the starter', async () => {
    const alice = await signedInUser('alice@example.com');
    const install = appInstall('alice');
    const link = await get(
      `/api/notion/get-notion-link?client=native&challenge=${install.challenge}`,
      alice.cookie
    );
    const { link: authorizeUrl } = (await link.json()) as { link: string };
    const state = new URL(authorizeUrl).searchParams.get('state') as string;

    const callback = await get(
      `/api/notion/connect?code=auth-code&state=${encodeURIComponent(state)}`,
      alice.cookie
    );

    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toMatch(
      /^twoanki:\/\/x-callback-url\/notion-connected\?handoff=[A-Za-z0-9_-]{43}$/
    );
    expect(await savedOwners()).toEqual([]);
  });

  it('asks a signed-out caller to sign in before completing', async () => {
    const alice = await signedInUser('alice@example.com');
    const install = appInstall('alice');
    const { handoff } = await approveInBrowser(alice.cookie, install.challenge);

    const completed = await postComplete('', {
      handoff,
      verifier: install.verifier,
    });

    expect(completed.status).toBe(401);
    expect(await savedOwners()).toEqual([]);
  });

  it('refuses another signed-in account that presents the handoff and verifier', async () => {
    const alice = await signedInUser('alice@example.com');
    const mallory = await signedInUser('mallory@example.com');
    const install = appInstall('alice');
    const { handoff } = await approveInBrowser(alice.cookie, install.challenge);

    const completed = await postComplete(mallory.cookie, {
      handoff,
      verifier: install.verifier,
    });

    expect(completed.status).toBe(400);
    expect(await completed.json()).toEqual({
      code: 'invalid_handoff',
      message: 'This Notion connection could not be completed. Start again.',
    });
    expect(await savedOwners()).toEqual([]);
  });

  it('keeps an app build that sends no challenge on the web page link', async () => {
    const alice = await signedInUser('alice@example.com');

    const link = await get(
      '/api/notion/get-notion-link?client=native',
      alice.cookie
    );

    expect(link.status).toBe(200);
    expect(await link.json()).toEqual({
      link: 'https://2anki.net/notion',
      isConnected: false,
      workspace: null,
    });
  });

  it('answers the eleventh completion in a minute with 429', async () => {
    const alice = await signedInUser('alice@example.com');
    const body = { handoff: 'h'.repeat(43), verifier: 'v' };
    const statuses: number[] = [];

    for (let request = 0; request < 11; request++) {
      statuses.push((await postComplete(alice.cookie, body)).status);
    }

    expect(statuses).toEqual([...Array(10).fill(400), 429]);
  });
});
