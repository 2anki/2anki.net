import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

const database = vi.hoisted(() => ({ current: null as Knex | null }));
const signedIn = vi.hoisted(() => ({ owner: 0 }));
const storage = vi.hoisted(() => ({
  getPresignedUrl: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('../data_layer', () => ({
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

import ImageOcclusionRouter from './ImageOcclusionRouter';
import SettingsRouter from './SettingsRouter';
import FavoriteRouter from './FavoriteRouter';

const ALICE = 7;
const BOB = 8;
const PAGE_ID = '1f2e3d4c-5b6a-4978-8a1b-2c3d4e5f6a7b';
const bobKey = `io-drafts/${BOB}/9b1e6c2a-7d40-4f3b-8e25-1a6d0c4f7b39.png`;

function parseStoredImages(response: unknown): unknown {
  const parseRow = (row: unknown) => {
    if (row != null && typeof row === 'object' && 'images' in row) {
      const { images } = row as { images: unknown };
      if (typeof images === 'string') {
        return { ...row, images: JSON.parse(images) };
      }
    }
    return row;
  };
  return Array.isArray(response) ? response.map(parseRow) : parseRow(response);
}

describe('save paths keep the owner and row identity from the session, not the body', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;

  function request(method: string, path: string, body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
    });
  }

  beforeEach(async () => {
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
      postProcessResponse: parseStoredImages,
    });
    await db.schema.createTable('io_drafts', (t) => {
      t.string('id')
        .primary()
        .defaultTo(db.raw('(lower(hex(randomblob(16))))'));
      t.integer('user_id').notNullable();
      t.text('name').notNullable();
      t.text('mode').notNullable();
      t.text('images').notNullable();
      t.timestamp('updated_at').defaultTo(db.fn.now());
    });
    await db.schema.createTable('settings', (t) => {
      t.integer('owner').notNullable();
      t.text('object_id').notNullable();
      t.text('title');
      t.text('payload');
      t.timestamp('updated_at');
      t.unique(['owner', 'object_id']);
    });
    await db.schema.createTable('favorites', (t) => {
      t.increments('id');
      t.text('object_id').notNullable();
      t.integer('owner').notNullable();
      t.string('type').notNullable();
    });
    database.current = db;
    storage.getPresignedUrl.mockImplementation(
      async (key: string) => `https://bucket.example.test/${key}?signed=1`
    );

    const app = express();
    app.use(express.json());
    app.use(ImageOcclusionRouter());
    app.use(SettingsRouter());
    app.use(FavoriteRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.destroy();
    vi.clearAllMocks();
  });

  it('stores a new draft under the signed-in user with a generated id', async () => {
    signedIn.owner = BOB;

    const res = await request('POST', '/api/image-occlusion/draft', {
      id: 'chosen-by-client',
      user_id: ALICE,
      updated_at: '2001-01-01T00:00:00.000Z',
      name: 'Anatomy',
      mode: 'hide_all',
      images: [],
    });
    const { id } = (await res.json()) as { id: string };
    const rows = await db('io_drafts').select('id', 'user_id', 'updated_at');

    expect(res.status).toBe(201);
    expect(id).not.toBe('chosen-by-client');
    expect(rows).toEqual([
      { id, user_id: BOB, updated_at: expect.not.stringMatching(/^2001/) },
    ]);
  });

  it('signs a draft image itself rather than returning a URL the client stored on it', async () => {
    signedIn.owner = BOB;
    const created = await request('POST', '/api/image-occlusion/draft', {
      name: 'Anatomy',
      mode: 'hide_all',
      images: [
        {
          s3Key: bobKey,
          imageName: 'plate.png',
          header: '',
          rects: [],
          presignedUrl: 'https://attacker.example.test/phish',
        },
      ],
    });
    const { id } = (await created.json()) as { id: string };

    const res = await request('GET', `/api/image-occlusion/draft/${id}`);
    const body = (await res.json()) as {
      user_id: number;
      images: Array<{ presignedUrl: string }>;
    };

    expect(body.user_id).toBe(BOB);
    expect(body.images.map((img) => img.presignedUrl)).toEqual([
      `https://bucket.example.test/${bobKey}?signed=1`,
    ]);
  });

  it('does not move a draft to another user when the update body names one', async () => {
    signedIn.owner = BOB;
    await db('io_drafts').insert({
      id: 'bob-draft',
      user_id: BOB,
      name: 'Anatomy',
      mode: 'hide_all',
      images: '[]',
    });

    await request('PUT', '/api/image-occlusion/draft/bob-draft', {
      id: 'other-id',
      user_id: ALICE,
      name: 'Renamed',
      mode: 'hide_one',
      images: [],
    });

    expect(await db('io_drafts').select('id', 'user_id', 'name')).toEqual([
      { id: 'bob-draft', user_id: BOB, name: 'Renamed' },
    ]);
  });

  it('saves card options on the caller’s row when the body names another owner', async () => {
    await db('settings').insert({
      owner: ALICE,
      object_id: PAGE_ID,
      payload: JSON.stringify({ cloze: 'true' }),
    });
    signedIn.owner = BOB;

    const res = await request('POST', `/api/settings/create/${PAGE_ID}`, {
      settings: {
        owner: ALICE,
        object_id: PAGE_ID,
        payload: { cloze: 'false' },
        title: 'Cardiology',
      },
    });
    const rows = await db('settings')
      .select('owner', 'payload', 'title')
      .orderBy('owner');

    expect(res.status).toBe(200);
    expect(rows).toEqual([
      { owner: ALICE, payload: JSON.stringify({ cloze: 'true' }), title: null },
      {
        owner: BOB,
        payload: JSON.stringify({ cloze: 'false' }),
        title: 'Cardiology',
      },
    ]);
  });

  it('saves a favorite for the caller when the body names another owner', async () => {
    signedIn.owner = BOB;

    const res = await request('POST', '/api/favorite/create', {
      id: PAGE_ID,
      type: 'page',
      owner: ALICE,
    });

    expect(res.status).toBe(200);
    expect(await db('favorites').select('object_id', 'owner')).toEqual([
      { object_id: PAGE_ID, owner: BOB },
    ]);
  });
});
