import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import knex, { Knex } from 'knex';

const database: Knex = knex({
  client: 'better-sqlite3',
  connection: { filename: ':memory:' },
  useNullAsDefault: true,
});

vi.mock('../data_layer', () => ({
  getDatabase: () => database,
}));

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: vi.fn(() => ({ recordEvent: vi.fn() })),
}));

import EventsRouter from './EventsRouter';

interface StoredErrorEvent {
  source: string;
  message: string;
  stack: string | null;
  url: string | null;
  user_agent: string | null;
  release: string | null;
  user_id: number | null;
  context: string | null;
}

const startServer = async () => {
  const app = express();
  app.use(express.json({ limit: '11kb' }));
  app.use(EventsRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

async function postError(body: Record<string, unknown>): Promise<number> {
  const { url, close } = await startServer();
  try {
    const res = await fetch(`${url}/api/events/errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.status;
  } finally {
    await close();
  }
}

const storedRows = (): Promise<StoredErrorEvent[]> =>
  database('error_events').select(
    'source',
    'message',
    'stack',
    'url',
    'user_agent',
    'release',
    'user_id',
    'context'
  );

beforeAll(async () => {
  await database.schema.createTable('error_events', (t) => {
    t.increments('id');
    t.string('source').notNullable();
    t.string('message_hash').notNullable();
    t.text('message').notNullable();
    t.text('stack');
    t.text('url');
    t.text('user_agent');
    t.string('release');
    t.integer('user_id');
    t.string('ip_hash');
    t.json('context');
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
});

beforeEach(async () => {
  await database('error_events').del();
});

afterAll(async () => {
  await database.destroy();
});

describe('POST /api/events/errors attribution', () => {
  it('does not store a user id the anonymous caller put in the body', async () => {
    const status = await postError({
      message: 'TypeError: forged attribution',
      source: 'web',
      userId: 42,
    });

    expect(status).toBe(202);
    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBeNull();
  });

  it('stores a body that claims to be a server error as a web error', async () => {
    const status = await postError({
      message: 'Error: pretending to be the server',
      source: 'server',
    });

    expect(status).toBe(202);
    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe('web');
  });

  it('still stores every field the web reporter sends', async () => {
    const status = await postError({
      message: 'TypeError: x is null',
      source: 'web',
      url: 'https://2anki.net/upload',
      userAgent: 'Mozilla/5.0',
      stack: 'at App.tsx:12',
      release: 'abc12345',
      context: { lang: 'en', translated: false },
    });

    expect(status).toBe(202);
    const rows = await storedRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      source: 'web',
      message: 'TypeError: x is null',
      url: 'https://2anki.net/upload',
      user_agent: 'Mozilla/5.0',
      stack: 'at App.tsx:12',
      release: 'abc12345',
      user_id: null,
    });
    expect(JSON.parse(rows[0].context ?? 'null')).toEqual({
      lang: 'en',
      translated: false,
    });
  });
});
