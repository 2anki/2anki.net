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

vi.mock('@notionhq/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@notionhq/client')>()),
  Client: class {
    pages = {
      retrieve: vi.fn().mockResolvedValue({
        object: 'page',
        parent: { type: 'workspace' },
        url: 'https://www.notion.so/Cardiology',
        properties: {
          title: {
            type: 'title',
            title: [{ type: 'text', plain_text: 'Cardiology' }],
          },
        },
      }),
    };
  },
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

import hashToken from '../lib/misc/hashToken';
import SettingsRouter from './SettingsRouter';

const ALICE = 7;
const BOB = 8;
const PAGE_ID = '1f2e3d4c-5b6a-4978-8a1b-2c3d4e5f6a7b';

describe('GET /api/settings/list fills in a missing title on the caller’s row only', () => {
  let db: Knex;
  let server: http.Server;
  let baseUrl: string;

  async function titleOf(owner: number): Promise<string | null> {
    const row = await db('settings')
      .where({ owner, object_id: PAGE_ID })
      .first();
    return row.title;
  }

  beforeEach(async () => {
    vi.stubEnv('THE_HASHING_SECRET', 'settings-title-test-secret');
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('settings', (t) => {
      t.integer('owner').notNullable();
      t.text('object_id').notNullable();
      t.text('title');
      t.text('payload');
      t.timestamp('updated_at');
    });
    await db.schema.createTable('notion_tokens', (t) => {
      t.integer('owner').notNullable();
      t.text('token').notNullable();
      t.timestamp('invalidated_at');
    });
    await db('notion_tokens').insert({
      owner: BOB,
      token: hashToken('secret_bob'),
    });
    await db('settings').insert([
      { owner: ALICE, object_id: PAGE_ID, title: 'My heart notes' },
      { owner: BOB, object_id: PAGE_ID, title: null },
    ]);
    database.current = db;

    const app = express();
    app.use(SettingsRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.destroy();
    vi.unstubAllEnvs();
  });

  it('saves the Notion title on the caller’s row and leaves another user’s title as they set it', async () => {
    signedIn.owner = BOB;

    const res = await fetch(`${baseUrl}/api/settings/list`);
    const body = (await res.json()) as {
      items: Array<{ pageId: string; title: string | null }>;
    };

    expect(res.status).toBe(200);
    expect(body.items).toEqual([
      expect.objectContaining({ pageId: PAGE_ID, title: 'Cardiology' }),
    ]);
    expect(await titleOf(BOB)).toBe('Cardiology');
    expect(await titleOf(ALICE)).toBe('My heart notes');
  });
});
