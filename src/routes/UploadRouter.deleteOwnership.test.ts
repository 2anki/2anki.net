import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

const database = vi.hoisted(() => ({ current: null as Knex | null }));
const signedIn = vi.hoisted(() => ({ owner: 0 }));
const storage = vi.hoisted(() => ({ delete: vi.fn() }));

vi.mock('../data_layer', () => ({
  __esModule: true,
  getDatabase: () => database.current,
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return storage;
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const middleware = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = signedIn.owner;
    next();
  };
  return {
    __esModule: true,
    default: middleware,
    OptionalAuthentication: middleware,
  };
});

import UploadRouter from './UploadRouter';

const ALICE = 7;
const BOB = 8;
const aliceKey = `${ALICE}-1766600000000-1f2e3d4c5b6a49788a1b2c3d4e5f6a7b.apkg`;
const bobKey = `${BOB}-1766600000001-9b1e6c2a7d404f3b8e251a6d0c4f7b39.apkg`;

describe('DELETE /api/upload/mine/:key only removes the caller’s own deck', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;

  function remove(key: string) {
    return fetch(`${baseUrl}/api/upload/mine/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    });
  }

  async function remainingKeys(): Promise<string[]> {
    const rows = await db('uploads').select('key').orderBy('key');
    return rows.map((row) => row.key as string);
  }

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('uploads', (t) => {
      t.increments('id');
      t.integer('owner').notNullable();
      t.text('key').notNullable();
      t.text('object_id');
    });
    await db.schema.createTable('jobs', (t) => {
      t.integer('id');
      t.text('object_id');
      t.integer('owner');
      t.text('status');
    });
    await db.schema.createTable('blocks', (t) => {
      t.integer('owner');
    });
    await db('uploads').insert([
      { owner: ALICE, key: aliceKey },
      { owner: BOB, key: bobKey, object_id: 'bob-page' },
    ]);
    database.current = db;
    storage.delete.mockResolvedValue(true);

    const app = express();
    app.use(UploadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.destroy();
    vi.clearAllMocks();
  });

  it('answers like a missing deck and leaves another user’s stored file alone', async () => {
    signedIn.owner = BOB;

    const res = await remove(aliceKey);

    expect(res.status).toBe(200);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(await remainingKeys()).toEqual([aliceKey, bobKey]);
  });

  it('deletes the caller’s own row and stored file', async () => {
    signedIn.owner = BOB;

    const res = await remove(bobKey);

    expect(res.status).toBe(200);
    expect(storage.delete.mock.calls).toEqual([[bobKey]]);
    expect(await remainingKeys()).toEqual([aliceKey]);
  });

  it('still removes the stored deck when the caller deletes their own finished job', async () => {
    await db('jobs').insert({
      id: 31,
      object_id: 'bob-page',
      owner: BOB,
      status: 'done',
    });
    signedIn.owner = BOB;

    const res = await fetch(`${baseUrl}/api/upload/jobs/31`, {
      method: 'DELETE',
    });

    expect(res.status).toBe(200);
    expect(storage.delete.mock.calls).toEqual([[bobKey]]);
    expect(await remainingKeys()).toEqual([aliceKey]);
    expect(await db('jobs').count({ n: '*' }).first()).toEqual({ n: 0 });
  });
});
