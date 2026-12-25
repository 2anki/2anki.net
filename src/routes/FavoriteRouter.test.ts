import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { type Knex } from 'knex';

const holder = vi.hoisted(() => ({
  db: null as Knex | null,
  retrievePage: vi.fn(),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

vi.mock('@notionhq/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@notionhq/client')>()),
  Client: class {
    pages = { retrieve: holder.retrievePage };
  },
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  },
}));

import FavoriteRouter from './FavoriteRouter';
import ErrorHandler from './middleware/ErrorHandler';
import hashToken from '../lib/misc/hashToken';

const PAGE_ID = '0f3c9a4e-1b2d-4c5e-8f6a-7b8c9d0e1f2a';

async function emptyDatabase(): Promise<Knex> {
  return knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
}

async function databaseWithFavoritesTables(): Promise<Knex> {
  const db = await emptyDatabase();
  await db.schema.createTable('favorites', (t) => {
    t.integer('owner').notNullable();
    t.text('object_id').notNullable();
    t.text('type').notNullable();
  });
  await db.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token').notNullable();
  });
  return db;
}

async function startServer() {
  const app = express();
  app.use(FavoriteRouter());
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      void ErrorHandler(res, req, err);
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function getFavorites() {
  const { server, url } = await startServer();
  try {
    const response = await fetch(`${url}/api/favorite`, {
      signal: AbortSignal.timeout(2000),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('GET /api/favorite', () => {
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', recordUnhandled);
    vi.stubEnv('THE_HASHING_SECRET', 'favorites-test-secret');
    holder.retrievePage.mockReset();
  });

  afterEach(async () => {
    process.off('unhandledRejection', recordUnhandled);
    vi.unstubAllEnvs();
    await holder.db?.destroy();
    holder.db = null;
  });

  test('answers an empty list when the favorites query rejects', async () => {
    holder.db = await emptyDatabase();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { status, body } = await getFavorites();

    expect(status).toBe(200);
    expect(body).toEqual([]);
    expect(unhandled).toEqual([]);
    expect(holder.retrievePage).not.toHaveBeenCalled();
  });

  test('lists each saved page as Notion returns it', async () => {
    holder.db = await databaseWithFavoritesTables();
    await holder.db('favorites').insert({
      owner: 42,
      object_id: PAGE_ID,
      type: 'page',
    });
    await holder.db('notion_tokens').insert({
      owner: 42,
      token: hashToken('secret_notion_token'),
    });
    holder.retrievePage.mockResolvedValue({
      object: 'page',
      id: PAGE_ID,
      url: 'https://www.notion.so/a-page',
    });

    const { status, body } = await getFavorites();

    expect(status).toBe(200);
    expect(body).toEqual([
      { object: 'page', id: PAGE_ID, url: 'https://www.notion.so/a-page' },
    ]);
    expect(holder.retrievePage).toHaveBeenCalledWith({ page_id: PAGE_ID });
  });

  test('answers an empty list without calling Notion when nothing is saved and Notion is not connected', async () => {
    holder.db = await databaseWithFavoritesTables();

    const { status, body } = await getFavorites();

    expect(status).toBe(200);
    expect(body).toEqual([]);
    expect(holder.retrievePage).not.toHaveBeenCalled();
  });
});
