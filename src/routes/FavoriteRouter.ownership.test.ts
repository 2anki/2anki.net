import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

const database = vi.hoisted(() => ({ current: null as Knex | null }));
const signedIn = vi.hoisted(() => ({ owner: 0 }));

vi.mock('../data_layer', () => ({
  getDatabase: () => database.current,
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = signedIn.owner;
    next();
  },
}));

import FavoriteRouter from './FavoriteRouter';

const ALICE = 7;
const BOB = 8;
const PAGE_ID = '1f2e3d4c-5b6a-4978-8a1b-2c3d4e5f6a7b';

describe('favorites are looked up within the caller’s own list', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;

  function post(path: string, body: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async function ownersOf(objectId: string): Promise<number[]> {
    const rows = await db('favorites')
      .where({ object_id: objectId })
      .orderBy('owner');
    return rows.map((row) => row.owner as number);
  }

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('favorites', (t) => {
      t.increments('id');
      t.text('object_id').notNullable();
      t.integer('owner').notNullable();
      t.string('type').notNullable();
    });
    await db('favorites').insert({
      object_id: PAGE_ID,
      owner: ALICE,
      type: 'page',
    });
    database.current = db;

    const app = express();
    app.use(express.json());
    app.use(FavoriteRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.destroy();
  });

  it('lets a user favorite a page another user already favorited', async () => {
    signedIn.owner = BOB;

    const res = await post('/api/favorite/create', {
      id: PAGE_ID,
      type: 'page',
    });

    expect(res.status).toBe(200);
    expect(await ownersOf(PAGE_ID)).toEqual([ALICE, BOB]);
  });

  it('still refuses a page already in the caller’s own favorites', async () => {
    signedIn.owner = ALICE;

    const res = await post('/api/favorite/create', {
      id: PAGE_ID,
      type: 'page',
    });

    expect(res.status).not.toBe(200);
    expect(await ownersOf(PAGE_ID)).toEqual([ALICE]);
  });

  it('leaves another user’s favorite in place when the caller removes the same page', async () => {
    signedIn.owner = BOB;

    const res = await post('/api/favorite/remove', { id: PAGE_ID });

    expect(res.status).toBe(200);
    expect(await ownersOf(PAGE_ID)).toEqual([ALICE]);
  });

  it('removes the caller’s own favorite', async () => {
    await db('favorites').insert({
      object_id: PAGE_ID,
      owner: BOB,
      type: 'page',
    });
    signedIn.owner = BOB;

    await post('/api/favorite/remove', { id: PAGE_ID });

    expect(await ownersOf(PAGE_ID)).toEqual([ALICE]);
  });
});
