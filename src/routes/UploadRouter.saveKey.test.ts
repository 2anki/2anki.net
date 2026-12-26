import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';
import { PutObjectCommand } from '@aws-sdk/client-s3';

const send = vi.hoisted(() => vi.fn());
const database = vi.hoisted(() => ({ current: null as Knex | null }));
const OWNER = 42;
const SERVER_KEY = new RegExp(
  `^${OWNER}-\\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.apkg$`
);

vi.mock('@aws-sdk/client-s3', async () => {
  const actual =
    await vi.importActual<typeof import('@aws-sdk/client-s3')>(
      '@aws-sdk/client-s3'
    );
  return {
    ...actual,
    S3Client: vi.fn().mockImplementation(function () {
      return { send };
    }),
  };
});

vi.mock('../data_layer', () => ({
  __esModule: true,
  getDatabase: () => database.current,
}));

vi.mock('./middleware/RequireAllowedOrigin', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = OWNER;
    res.locals.subscriber = true;
    next();
  },
}));

import UploadRouter from './UploadRouter';
import { buildTinyApkg } from '../test/fixtures/apkg/buildTinyApkg';
import { behindPrefix } from '../test/behindPrefix';

const HOSTILE_NAMES: [string, string][] = [
  ['parent traversal', '../../etc/passwd'],
  ['a leading slash', '/var/www/deck'],
  ['backslash traversal', '..\\..\\windows\\deck'],
  ['control characters', 'week\u0000one\u0007\u001b[2J\u202Egkpa'],
  ['a very long name', `${'a'.repeat(5000)}/b`],
  ['a double extension', 'deck.php.apkg'],
];

function putKeys(): string[] {
  return send.mock.calls
    .map(([command]) => command)
    .filter((command) => command instanceof PutObjectCommand)
    .map((command: PutObjectCommand) => command.input.Key as string);
}

describe('POST /api/upload/save storage key', () => {
  let server: http.Server;
  let baseUrl: string;
  let db: Knex;

  beforeAll(async () => {
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    database.current = db;
    await db.schema.createTable('uploads', (t) => {
      t.increments('id').primary();
      t.integer('owner').notNullable();
      t.text('key').notNullable();
      t.text('filename');
      t.text('object_id');
      t.float('size_mb');
      t.text('source');
      t.text('dedupe_key');
      t.timestamp('created_at').defaultTo(db.fn.now());
    });
    const app = express();
    app.use(UploadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    send.mockReset().mockResolvedValue({});
    await db('uploads').del();
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.destroy();
  });

  async function save(
    name: string,
    fileName = 'deck.apkg',
    bytes: Buffer = Buffer.from('PK\u0003\u0004apkg')
  ) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), fileName);
    form.append('name', name);
    return fetch(`${baseUrl}/api/upload/save`, {
      method: 'POST',
      headers: { Origin: 'https://2anki.net' },
      body: form,
    });
  }

  it.each(HOSTILE_NAMES)(
    'stores a deck named with %s under a server-generated key',
    async (_label, name) => {
      const response = await save(name);

      expect(response.status).toBe(200);
      const keys = putKeys();
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(SERVER_KEY);
      const body = (await response.json()) as { key: string; filename: string };
      expect(body.key).toBe(keys[0]);
      const [row] = await db('uploads').select('key', 'owner');
      expect(row).toEqual({ key: keys[0], owner: OWNER });
    }
  );

  it.each(HOSTILE_NAMES)(
    'keeps a display name with %s free of path separators and control characters',
    async (_label, name) => {
      const response = await save(name);

      const body = (await response.json()) as { filename: string };
      expect(body.filename).toMatch(/\.apkg$/);
      expect(body.filename).not.toMatch(
        /[/\\\p{Cc}\u202A-\u202E\u2066-\u2069]/u
      );
      expect(body.filename.length).toBeLessThanOrEqual(205);
      const [row] = await db('uploads').select('filename');
      expect(row.filename).toBe(body.filename);
    }
  );

  it('keeps an ordinary deck name as the display name', async () => {
    const response = await save('Pharmacology – Woche 3 細胞');

    const body = (await response.json()) as { filename: string };
    expect(body.filename).toBe('Pharmacology – Woche 3 細胞.apkg');
  });

  it('falls back to the uploaded file name when no name is sent', async () => {
    const response = await save('', 'Cardiology.apkg');

    const body = (await response.json()) as { key: string; filename: string };
    expect(body.filename).toBe('Cardiology.apkg');
    expect(body.key).toMatch(SERVER_KEY);
  });

  it('refuses a file whose extension is not .apkg without storing it', async () => {
    const response = await save('Deck', 'deck.apkg.html');

    expect(response.status).toBe(400);
    expect(putKeys()).toEqual([]);
  });

  it.each([
    ['HTML', Buffer.from('<!doctype html><html></html>')],
    ['a PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ])(
    'refuses an .apkg whose bytes are %s with the not-a-deck answer and stores nothing',
    async (_label, bytes) => {
      const response = await save('Deck', 'deck.apkg', bytes);

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: 'Only .apkg decks can be saved.',
      });
      expect(putKeys()).toEqual([]);
      expect(await db('uploads').count({ n: '*' })).toEqual([{ n: 0 }]);
    }
  );

  it('stores a real deck that starts with the spanning marker', async () => {
    const deck = behindPrefix(
      Buffer.from([0x50, 0x4b, 0x07, 0x08]),
      buildTinyApkg()
    );

    const response = await save('Arithmetic', 'deck.apkg', deck);

    expect(response.status).toBe(200);
    expect(putKeys()).toHaveLength(1);
  });

  it('stores a real deck built by the exporter', async () => {
    const response = await save('Arithmetic', 'deck.apkg', buildTinyApkg());

    expect(response.status).toBe(200);
    expect(putKeys()).toHaveLength(1);
  });
});
