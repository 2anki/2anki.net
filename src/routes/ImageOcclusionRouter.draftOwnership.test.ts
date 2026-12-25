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

const ALICE = 7;
const BOB = 8;
const aliceKey = `io-drafts/${ALICE}/2f0c1d7e-4b8a-4d6e-9a51-0c3b7e2d9f14.png`;
const bobKey = `io-drafts/${BOB}/9b1e6c2a-7d40-4f3b-8e25-1a6d0c4f7b39.png`;

function image(s3Key: string) {
  return {
    s3Key,
    imageName: 'plate.png',
    header: 'Brachial plexus',
    rects: [{ x: 1, y: 2, w: 3, h: 4, label: 'C5' }],
  };
}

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

describe('image-occlusion drafts only reach the caller’s own images', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;

  async function seedDraft(userId: number, keys: string[]): Promise<string> {
    const id = `draft-${userId}-${keys.length}`;
    await db('io_drafts').insert({
      id,
      user_id: userId,
      name: 'Anatomy',
      mode: 'hide_all',
      images: JSON.stringify(keys.map(image)),
    });
    return id;
  }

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
    database.current = db;
    storage.getPresignedUrl.mockImplementation(
      async (key: string) => `https://bucket.example.test/${key}`
    );
    storage.delete.mockResolvedValue(true);

    const app = express();
    app.use(express.json());
    app.use(ImageOcclusionRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.destroy();
    vi.clearAllMocks();
  });

  it('does not sign a URL for another user’s image saved into a new draft', async () => {
    signedIn.owner = BOB;
    const created = await request('POST', '/api/image-occlusion/draft', {
      name: 'Anatomy',
      mode: 'hide_all',
      images: [image(aliceKey), image(bobKey)],
    });
    const { id } = (await created.json()) as { id: string };

    const res = await request('GET', `/api/image-occlusion/draft/${id}`);
    const body = (await res.json()) as {
      images: Array<{ s3Key: string; presignedUrl: string }>;
    };

    expect(res.status).toBe(200);
    expect(body.images.map((img) => img.s3Key)).toEqual([bobKey]);
    expect(storage.getPresignedUrl.mock.calls.map(([key]) => key)).toEqual([
      bobKey,
    ]);
  });

  it('does not store another user’s image when a draft is updated', async () => {
    signedIn.owner = BOB;
    const id = await seedDraft(BOB, [bobKey]);

    await request('PUT', `/api/image-occlusion/draft/${id}`, {
      name: 'Anatomy',
      mode: 'hide_all',
      images: [image(bobKey), image(aliceKey)],
    });
    const res = await request('GET', `/api/image-occlusion/draft/${id}`);
    const body = (await res.json()) as { images: Array<{ s3Key: string }> };

    expect(body.images.map((img) => img.s3Key)).toEqual([bobKey]);
  });

  it.each([
    ['another user’s draft folder', aliceKey],
    [
      'a deck upload outside the draft folders',
      `${ALICE}-1766600000000-a.apkg`,
    ],
    ['a nested path under the caller’s folder', `io-drafts/${BOB}/x/y.png`],
    ['a parent-directory escape', `io-drafts/${BOB}/../${ALICE}/a.png`],
  ])(
    'neither signs nor deletes %s already stored on a draft',
    async (_label, foreignKey) => {
      signedIn.owner = BOB;
      const id = await seedDraft(BOB, [foreignKey, bobKey]);

      const read = await request('GET', `/api/image-occlusion/draft/${id}`);
      const readBody = (await read.json()) as {
        images: Array<{ s3Key: string }>;
      };
      const removed = await request(
        'DELETE',
        `/api/image-occlusion/draft/${id}`
      );

      expect(readBody.images.map((img) => img.s3Key)).toEqual([bobKey]);
      expect(removed.status).toBe(200);
      expect(storage.getPresignedUrl.mock.calls.map(([key]) => key)).toEqual([
        bobKey,
      ]);
      expect(storage.delete.mock.calls.map(([key]) => key)).toEqual([bobKey]);
    }
  );

  it('counts only the caller’s own images and cards in the draft list', async () => {
    signedIn.owner = BOB;
    const id = await seedDraft(BOB, [aliceKey, bobKey]);

    const res = await request('GET', '/api/image-occlusion/drafts');
    const body = (await res.json()) as Array<{
      id: string;
      imageCount: number;
      cardCount: number;
    }>;

    expect(res.status).toBe(200);
    expect(body).toEqual([
      expect.objectContaining({ id, imageCount: 1, cardCount: 1 }),
    ]);
  });

  it('lists the owner’s own images and cards unchanged', async () => {
    signedIn.owner = ALICE;
    const secondKey = `io-drafts/${ALICE}/5c7e0a91-3f2d-4b6e-8c14-7d9a2e0b6f53.jpg`;
    const id = await seedDraft(ALICE, [aliceKey, secondKey]);

    const res = await request('GET', '/api/image-occlusion/drafts');
    const body = (await res.json()) as Array<{
      id: string;
      imageCount: number;
      cardCount: number;
    }>;

    expect(body).toEqual([
      expect.objectContaining({ id, imageCount: 2, cardCount: 2 }),
    ]);
  });

  it('answers 404 for another user’s draft and leaves its images alone', async () => {
    const aliceDraft = await seedDraft(ALICE, [aliceKey]);
    signedIn.owner = BOB;

    const read = await request(
      'GET',
      `/api/image-occlusion/draft/${aliceDraft}`
    );
    await request('DELETE', `/api/image-occlusion/draft/${aliceDraft}`);

    expect(read.status).toBe(404);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(await db('io_drafts').where({ id: aliceDraft }).first()).toEqual(
      expect.objectContaining({ user_id: ALICE })
    );
  });

  it('returns and deletes the owner’s own images unchanged', async () => {
    signedIn.owner = ALICE;
    const secondKey = `io-drafts/${ALICE}/5c7e0a91-3f2d-4b6e-8c14-7d9a2e0b6f53.jpg`;
    const id = await seedDraft(ALICE, [aliceKey, secondKey]);

    const read = await request('GET', `/api/image-occlusion/draft/${id}`);
    const readBody = (await read.json()) as {
      images: Array<{ s3Key: string; presignedUrl: string; rects: unknown }>;
    };
    await request('DELETE', `/api/image-occlusion/draft/${id}`);

    expect(readBody.images).toEqual([
      {
        ...image(aliceKey),
        presignedUrl: `https://bucket.example.test/${aliceKey}`,
      },
      {
        ...image(secondKey),
        presignedUrl: `https://bucket.example.test/${secondKey}`,
      },
    ]);
    expect(storage.delete.mock.calls.map(([key]) => key)).toEqual([
      aliceKey,
      secondKey,
    ]);
  });
});
