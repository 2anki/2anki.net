import { vi, type Mock } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../controllers/IndexController/getIndexFileContents', () => ({
  getIndexFileContents: () => '<html><head></head><body>shell</body></html>',
}));

vi.mock('../controllers/IndexController/getPrerenderedPage', () => ({
  getPrerenderedPage: () => null,
}));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import knex from 'knex';

import DefaultRouter from './DefaultRouter';
import VersionRouter from './VersionRouter';
import { track } from '../services/events/track';

const SECRET = 'session-cookie-test-secret';
const NOW = new Date('2026-12-24T12:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const DAY_SECONDS = 24 * 60 * 60;
const SIGNED_IN_TEN_DAYS_AGO = NOW_SECONDS - 10 * DAY_SECONDS;
const ORIGINAL_EXPIRY_SECONDS = SIGNED_IN_TEN_DAYS_AGO + 30 * DAY_SECONDS;
const OWNER = 7;

function signSession(
  payload: Record<string, unknown>,
  secret = SECRET
): string {
  return jwt.sign(payload, secret, { noTimestamp: true });
}

const LIVE_SESSION = signSession({
  userId: OWNER,
  iat: SIGNED_IN_TEN_DAYS_AGO,
  exp: ORIGINAL_EXPIRY_SECONDS,
});

async function makeDatabase(storedTokens: string[]): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('users', (t) => {
    t.integer('id').primary();
  });
  await db('users').insert({ id: OWNER });
  await db.schema.createTable('access_tokens', (t) => {
    t.increments('id');
    t.string('token', 1024);
    t.integer('owner');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  for (const token of storedTokens) {
    await db('access_tokens').insert({ token, owner: OWNER });
  }
  return db;
}

let server: http.Server;
let base: string;

beforeAll(async () => {
  process.env.SECRET = SECRET;
  const app = express();
  app.use(cookieParser());
  app.use(VersionRouter());
  app.use(DefaultRouter());
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  (track as Mock).mockReset();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await holder.db?.destroy();
  holder.db = null;
});

async function loadApp(cookie?: string, pathAndQuery = '/upload') {
  const response = await fetch(`${base}${pathAndQuery}`, {
    headers: cookie == null ? {} : { cookie },
    redirect: 'manual',
  });
  return {
    status: response.status,
    body: await response.text(),
    setCookies: response.headers.getSetCookie(),
    cacheControl: response.headers.get('cache-control'),
  };
}

function attributesOf(setCookie: string): string[] {
  return setCookie.split(';').map((part) => part.trim());
}

describe('loading the app re-issues the session cookie', () => {
  it.each([
    ['/upload', 200],
    ['/notion', 200],
    ['/index.html', 200],
    ['/no-such-page', 404],
  ])(
    're-sends a live session on %s as HttpOnly with the expiry the token already had',
    async (pathAndQuery, status) => {
      holder.db = await makeDatabase([LIVE_SESSION]);

      const page = await loadApp(`token=${LIVE_SESSION}`, pathAndQuery);

      expect(page.status).toBe(status);
      expect(page.body).toContain('shell');
      expect(page.setCookies).toHaveLength(1);
      expect(attributesOf(page.setCookies[0])).toEqual([
        `token=${LIVE_SESSION}`,
        'Path=/',
        `Expires=${new Date(ORIGINAL_EXPIRY_SECONDS * 1000).toUTCString()}`,
        'HttpOnly',
        'SameSite=Lax',
      ]);
    }
  );

  it('marks the page private when it carries the re-issued cookie', async () => {
    holder.db = await makeDatabase([LIVE_SESSION]);

    const page = await loadApp(`token=${LIVE_SESSION}`);

    expect(page.cacheControl).toBe('private, no-cache, must-revalidate');
  });

  it('keeps the shared shell caching for a signed-out load', async () => {
    holder.db = await makeDatabase([]);

    const page = await loadApp();

    expect(page.cacheControl).toBe('no-cache, must-revalidate');
  });

  it('re-issues the cookie once and still records the connector arrival on /pricing', async () => {
    holder.db = await makeDatabase([LIVE_SESSION]);

    const page = await loadApp(
      `token=${LIVE_SESSION}`,
      '/pricing?ref=mcp&k=limit&a=a'
    );

    expect(page.status).toBe(200);
    expect(page.setCookies).toHaveLength(1);
    expect(attributesOf(page.setCookies[0])).toEqual(
      expect.arrayContaining([`token=${LIVE_SESSION}`, 'HttpOnly'])
    );
    await vi.waitFor(() => expect(track).toHaveBeenCalledTimes(1));
    expect(track).toHaveBeenCalledWith(
      'connector_link_arrived',
      expect.objectContaining({
        userId: OWNER,
        props: expect.objectContaining({
          limit_kind: 'limit',
          arm: 'a',
          signed_in: true,
        }),
      })
    );
  });

  it('marks the re-issued cookie Secure in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    holder.db = await makeDatabase([LIVE_SESSION]);

    const page = await loadApp(`token=${LIVE_SESSION}`);

    expect(attributesOf(page.setCookies[0])).toEqual(
      expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Lax'])
    );
  });

  it.each([
    ['a signed-out visitor', undefined, [LIVE_SESSION]],
    [
      'a token signed with another secret',
      `token=${signSession({ userId: OWNER, exp: ORIGINAL_EXPIRY_SECONDS }, 'not-the-secret')}`,
      [],
    ],
    [
      'an expired token',
      `token=${signSession({ userId: OWNER, exp: NOW_SECONDS - 60 })}`,
      [],
    ],
    ['a token whose session was signed out', `token=${LIVE_SESSION}`, []],
    [
      'a token with no expiry',
      `token=${signSession({ userId: OWNER })}`,
      [signSession({ userId: OWNER })],
    ],
  ])('sends no cookie for %s', async (_label, cookie, storedTokens) => {
    holder.db = await makeDatabase(storedTokens);

    const page = await loadApp(cookie);

    expect(page.status).toBe(200);
    expect(page.body).toContain('shell');
    expect(page.setCookies).toEqual([]);
  });

  it('leaves API responses alone, so native and MCP API callers get no cookie', async () => {
    holder.db = await makeDatabase([LIVE_SESSION]);

    const response = await fetch(`${base}/api/version`, {
      headers: { cookie: `token=${LIVE_SESSION}` },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toHaveProperty('version');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('still serves the app when the session lookup fails', async () => {
    holder.db = await makeDatabase([LIVE_SESSION]);
    await holder.db.destroy();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const page = await loadApp(`token=${LIVE_SESSION}`);

    expect(page.status).toBe(200);
    expect(page.body).toContain('shell');
    expect(page.setCookies).toEqual([]);
    expect(warn).toHaveBeenCalledWith('[session-cookie] not re-issued', {
      errorClass: 'Error',
    });
    warn.mockRestore();
  });
});
