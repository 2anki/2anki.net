import { vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

const notionSdk = vi.hoisted(() => ({
  blocksChildrenList: vi.fn(),
  pagesRetrieve: vi.fn(),
  pagesCreate: vi.fn(),
  databasesRetrieve: vi.fn(),
  dataSourcesRetrieve: vi.fn(),
  dataSourcesQuery: vi.fn(),
}));

const docker = vi.hoisted(() => ({
  listContainers: vi.fn(),
  createContainer: vi.fn(),
  getContainer: vi.fn(),
}));

const testDatabase = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@notionhq/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@notionhq/client')>();
  return {
    ...actual,
    Client: vi.fn(function () {
      return {
        blocks: { children: { list: notionSdk.blocksChildrenList } },
        pages: {
          retrieve: notionSdk.pagesRetrieve,
          create: notionSdk.pagesCreate,
        },
        databases: { retrieve: notionSdk.databasesRetrieve },
        dataSources: {
          retrieve: notionSdk.dataSourcesRetrieve,
          query: notionSdk.dataSourcesQuery,
        },
      };
    }),
  };
});

vi.mock('dockerode', () => ({
  default: vi.fn(function () {
    return docker;
  }),
}));

vi.mock('../data_layer', () => ({
  getDatabase: () => testDatabase.current,
}));

import AnkifyRouter from './AnkifyRouter';
import ErrorHandler from './middleware/ErrorHandler';
import hashToken from '../lib/misc/hashToken';
import { INTERNAL_FAULT_MESSAGE } from '../lib/errors/internalFault';
import { NOTION_RECONNECT_NEEDED } from '../lib/ankify/notionReconnectNeeded';
import {
  ANKI_CLIENT_RESTARTING_MESSAGE,
  ANKI_CLIENT_RESTART_FAILED_MESSAGE,
} from '../lib/ankify/offlineBackoff';
import { ANKI_OFFLINE_SKIP_MESSAGE } from '../usecases/ankify/SyncNotionPageToRacUseCase';
import { AnkifyNotionSubscriptionsRepository } from '../data_layer/ankify/AnkifyNotionSubscriptionsRepository';

const SECRET = 'ankify-error-copy-test-secret';
const AUTO_SYNC_PRODUCT_ID = 'prod_test_auto_sync';
const NOTION_INTERNAL_TEXT =
  'Could not find block with ID: 5f2c. Make sure the relevant pages and databases are shared with your integration. request_id 9f1c-secret';
const ANKI_CONNECT_INTERNAL_TEXT =
  'cannot create note: collection.media at /home/anki/.local/share/Anki2/7c1e-secret is locked';
const ANKI_WEB_INTERNAL_TEXT =
  'sync failed: https://sync.ankiweb.net/msync/5d7a-secret answered 500';
const DOCKER_INTERNAL_TEXT =
  '(HTTP code 500) server error - failed to create task: /var/lib/docker/overlay2/3f9c-secret';
const BOOLEAN_COLUMNS = [
  'patreon',
  'ankify_access',
  'email_verified',
  'active',
  'enabled',
  'locked',
];

const notionValidationError = () =>
  new APIResponseError({
    code: APIErrorCode.ValidationError,
    status: 400,
    message: NOTION_INTERNAL_TEXT,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c-secret',
  });

const toPgBooleans = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(toPgBooleans);
  }
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const row: Record<string, unknown> = { ...value };
  for (const column of BOOLEAN_COLUMNS) {
    if (typeof row[column] === 'number') {
      row[column] = row[column] === 1;
    }
  }
  return row;
};

interface SqliteConnection {
  function(
    name: string,
    options: { varargs: boolean },
    fn: (...args: unknown[]) => unknown
  ): void;
}

async function createDatabase(filename: string): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 3,
      afterCreate: (connection: SqliteConnection, done: () => void) => {
        connection.function('pg_try_advisory_lock', { varargs: true }, () => 1);
        connection.function('pg_advisory_unlock', { varargs: true }, () => 1);
        done();
      },
    },
    postProcessResponse: toPgBooleans,
  });
  await database.schema.createTable('users', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable();
    t.boolean('patreon').nullable();
    t.boolean('ankify_access').nullable();
    t.boolean('email_verified').notNullable().defaultTo(true);
    t.text('created_at').nullable();
  });
  await database.schema.createTable('access_tokens', (t) => {
    t.increments('id').primary();
    t.text('token').notNullable();
    t.integer('owner').notNullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('subscriptions', (t) => {
    t.increments('id').primary();
    t.text('email').notNullable();
    t.text('linked_email').nullable();
    t.boolean('active').notNullable().defaultTo(false);
    t.text('stripe_product_id').nullable();
    t.text('payload').nullable();
    t.text('created_at').nullable();
  });
  await database.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token').notNullable();
  });
  await database.schema.createTable('ankify_clients', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.text('container_id').notNullable();
    t.text('container_name').nullable();
    t.integer('anki_port').notNullable();
    t.integer('vnc_port').notNullable();
    t.integer('novnc_port').notNullable();
    t.text('anki_connect_api_key').nullable();
    t.text('status').notNullable().defaultTo('active');
    t.timestamp('created_at').defaultTo(database.fn.now());
    t.timestamp('last_active_at').nullable();
  });
  await database.schema.createTable('ankify_notion_subscriptions', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.integer('ankify_client_id').notNullable();
    t.text('notion_page_id').notNullable();
    t.text('notion_page_title').nullable();
    t.text('notion_page_url').nullable();
    t.text('notion_page_icon').nullable();
    t.text('target_deck').nullable();
    t.text('notion_object_type').nullable();
    t.boolean('enabled').notNullable().defaultTo(true);
    t.timestamp('last_polled_at').nullable();
    t.timestamp('last_synced_at').nullable();
    t.text('last_error').nullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
    t.timestamp('updated_at').defaultTo(database.fn.now());
    t.unique(['owner', 'notion_page_id']);
  });
  await database.schema.createTable('ankify_sync_logs', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.text('kind').notNullable();
    t.text('status').notNullable();
    t.text('message').notNullable();
    t.text('payload').nullable();
    t.timestamp('created_at').defaultTo(database.fn.now());
  });
  await database.schema.createTable('ankify_sync_mappings', (t) => {
    t.increments('id').primary();
    t.integer('ankify_client_id').notNullable();
    t.text('source_id').notNullable();
    t.text('source_type').notNullable();
    t.integer('anki_note_id').notNullable();
    t.text('deck_name').nullable();
    t.text('content_hash').nullable();
    t.timestamp('last_synced_at').defaultTo(database.fn.now());
    t.unique(['ankify_client_id', 'source_id']);
  });
  await database.schema.createTable('ankify_sync_conflicts', (t) => {
    t.increments('id').primary();
    t.integer('ankify_client_id').notNullable();
    t.text('source_id').notNullable();
    t.text('status').notNullable().defaultTo('pending');
  });
  await database.schema.createTable('settings', (t) => {
    t.increments('id').primary();
    t.text('owner').notNullable();
    t.text('object_id').notNullable();
    t.text('payload').nullable();
    t.text('title').nullable();
    t.timestamp('updated_at').defaultTo(database.fn.now());
  });
  return database;
}

interface FakeAnkiConnect {
  port: number;
  actions: string[];
  close: () => Promise<void>;
}

const ANKI_CONNECT_RESULTS = new Map<string, unknown>([
  ['version', 6],
  ['deckNames', []],
  ['deckNamesAndIds', {}],
  ['modelNames', []],
  ['modelFieldNames', []],
  ['getMediaFilesNames', []],
  ['apiReflect', []],
  ['createDeck', 1],
  ['createModel', {}],
  ['addNote', 1],
  [
    'getNumCardsReviewedByDay',
    [
      ['2026-12-01', 5],
      ['2026-12-02', 3],
    ],
  ],
]);

async function startFakeAnkiConnect(
  failingAction: string,
  failure: string
): Promise<FakeAnkiConnect> {
  const actions: string[] = [];
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      const { action } = JSON.parse(body) as { action: string };
      actions.push(action);
      const reply =
        action === failingAction
          ? { result: null, error: failure }
          : { result: ANKI_CONNECT_RESULTS.get(action) ?? null, error: null };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, resolve));
  const { port } = fake.address() as AddressInfo;
  return {
    port,
    actions,
    close: () =>
      new Promise<void>((resolve, reject) => {
        fake.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const PAGE_WITH_ONE_CARD = 'page-with-one-card';
const CARD_BLOCK_ID = 'card-toggle-block';

const notionPageWithOneCard = () => {
  notionSdk.pagesRetrieve.mockResolvedValue({
    object: 'page',
    id: PAGE_WITH_ONE_CARD,
    url: null,
    icon: null,
    last_edited_time: '2026-12-01T12:00:00.000Z',
    properties: {
      title: { type: 'title', title: [{ plain_text: 'One card' }] },
    },
  });
  notionSdk.blocksChildrenList.mockImplementation(
    async ({ block_id }: { block_id: string }) => ({
      results:
        block_id === PAGE_WITH_ONE_CARD
          ? [
              {
                object: 'block',
                id: CARD_BLOCK_ID,
                type: 'toggle',
                has_children: true,
                last_edited_time: '2026-12-01T12:00:00.000Z',
                toggle: { rich_text: [{ plain_text: 'Question' }] },
              },
            ]
          : [
              {
                object: 'block',
                id: 'card-answer-block',
                type: 'paragraph',
                has_children: false,
                last_edited_time: '2026-12-01T12:00:00.000Z',
                paragraph: { rich_text: [{ plain_text: 'Answer' }] },
              },
            ],
      next_cursor: null,
      has_more: false,
    })
  );
};

type Population = 'lifetime' | 'comp' | 'auto_sync' | 'free';

async function signIn(database: Knex, population: Population) {
  const email = `${population}@example.com`;
  const [{ id }] = await database('users')
    .insert({
      email,
      patreon: population === 'lifetime',
      ankify_access: population === 'comp',
    })
    .returning('id');
  if (population === 'auto_sync') {
    await database('subscriptions').insert({
      email,
      linked_email: email,
      active: true,
      stripe_product_id: AUTO_SYNC_PRODUCT_ID,
    });
  }
  const token = jwt.sign({ userId: id }, SECRET, { algorithm: 'HS256' });
  await database('access_tokens').insert({ token, owner: id });
  await database('notion_tokens').insert({
    owner: id,
    token: hashToken('notion-integration-token'),
  });
  const [{ id: clientId }] = await database('ankify_clients')
    .insert({
      owner: id,
      container_id: `container-${id}`,
      anki_port: 20000 + id,
      vnc_port: 0,
      novnc_port: 22000 + id,
    })
    .returning('id');
  return { owner: id as number, clientId: clientId as number, token };
}

describe('Ankify routes answer with coded copy, not raw error text', () => {
  let tmpDir: string;
  let database: Knex;
  let server: http.Server;
  let baseUrl: string;

  beforeEach(async () => {
    vi.stubEnv('SECRET', SECRET);
    vi.stubEnv('THE_HASHING_SECRET', 'ankify-error-copy-hashing-secret');
    vi.stubEnv('AUTO_SYNC_PRODUCT_ID', AUTO_SYNC_PRODUCT_ID);
    vi.stubEnv('SPACES_ENDPOINT', 'https://test.spaces.example.com');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ankify-error-copy-'));
    database = await createDatabase(path.join(tmpDir, 'test.sqlite'));
    testDatabase.current = database;
    notionSdk.blocksChildrenList.mockReset();
    notionSdk.pagesRetrieve.mockReset();
    notionSdk.pagesCreate.mockReset();
    notionSdk.databasesRetrieve.mockReset();
    notionSdk.dataSourcesRetrieve.mockReset();
    notionSdk.dataSourcesQuery.mockReset();
    docker.listContainers.mockReset();
    docker.createContainer.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use(AnkifyRouter());
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (err) {
          void ErrorHandler(res, req, err);
          return;
        }
        next();
      }
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await database.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const request = (
    method: 'GET' | 'POST',
    route: string,
    token: string | null,
    body?: unknown
  ) =>
    fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token == null ? {} : { Cookie: `token=${token}` }),
      },
      body: body == null ? undefined : JSON.stringify(body),
    });

  describe.each<Population>(['lifetime', 'comp', 'auto_sync'])(
    'a %s subscriber whose sync Notion refuses',
    (population) => {
      it('records the raw error, keeps the deck polling and lists only the code', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const user = await signIn(database, population);
        notionSdk.pagesRetrieve.mockRejectedValue(notionValidationError());
        notionSdk.blocksChildrenList.mockRejectedValue(notionValidationError());

        const subscribe = await request(
          'POST',
          '/api/ankify/subscriptions',
          user.token,
          { notion_page_id: 'page-id' }
        );
        expect(subscribe.status).toBe(400);
        expect(await subscribe.text()).not.toContain('9f1c-secret');

        const stored = await database('ankify_notion_subscriptions')
          .where({ owner: user.owner })
          .first();
        expect(stored).toMatchObject({
          enabled: true,
          last_error: NOTION_INTERNAL_TEXT,
        });
        const polled = await new AnkifyNotionSubscriptionsRepository(
          database
        ).listEnabled();
        expect(polled.map((s) => s.id)).toEqual([stored.id]);

        const list = await request(
          'GET',
          '/api/ankify/subscriptions',
          user.token
        );
        const text = await list.text();

        expect(list.status).toBe(200);
        expect(text).not.toContain('9f1c-secret');
        expect(text).not.toContain('Could not find block');
        expect(JSON.parse(text)).toEqual([
          expect.objectContaining({
            id: stored.id,
            notion_page_id: 'page-id',
            enabled: true,
            last_error: 'sync_failed',
          }),
        ]);
      });
    }
  );

  it.each([
    ['a clean sync', null],
    ['a revoked Notion connection', NOTION_RECONNECT_NEEDED],
    ['an offline client', ANKI_OFFLINE_SKIP_MESSAGE],
    ['a restarting client', ANKI_CLIENT_RESTARTING_MESSAGE],
    ['a client that could not restart', ANKI_CLIENT_RESTART_FAILED_MESSAGE],
  ])('lists %s with its stored status unchanged', async (_label, lastError) => {
    const user = await signIn(database, 'lifetime');
    await database('ankify_notion_subscriptions').insert({
      owner: user.owner,
      ankify_client_id: user.clientId,
      notion_page_id: 'page-id',
      last_error: lastError,
    });

    const list = await request('GET', '/api/ankify/subscriptions', user.token);

    expect(await list.json()).toEqual([
      expect.objectContaining({ last_error: lastError }),
    ]);
  });

  it('lists a partial sync whose card error carries raw text as the code', async () => {
    const user = await signIn(database, 'lifetime');
    await database('ankify_notion_subscriptions').insert({
      owner: user.owner,
      ankify_client_id: user.clientId,
      notion_page_id: 'page-id',
      last_error: `2 cards failed: ${NOTION_INTERNAL_TEXT}`,
    });

    const list = await request('GET', '/api/ankify/subscriptions', user.token);
    const text = await list.text();

    expect(text).not.toContain('9f1c-secret');
    expect(JSON.parse(text)).toEqual([
      expect.objectContaining({ last_error: 'sync_failed' }),
    ]);
  });

  it('refuses a signed-out caller with 401 before reading any subscription', async () => {
    const user = await signIn(database, 'lifetime');
    await database('ankify_notion_subscriptions').insert({
      owner: user.owner,
      ankify_client_id: user.clientId,
      notion_page_id: 'page-id',
      last_error: NOTION_INTERNAL_TEXT,
    });

    const list = await request('GET', '/api/ankify/subscriptions', null);

    expect(list.status).toBe(401);
    expect(await list.json()).toEqual({ message: 'Authentication required' });
  });

  it('refuses a signed-in caller without Ankify access with 403', async () => {
    const user = await signIn(database, 'free');
    await database('ankify_notion_subscriptions').insert({
      owner: user.owner,
      ankify_client_id: user.clientId,
      notion_page_id: 'page-id',
      last_error: NOTION_INTERNAL_TEXT,
    });

    const list = await request('GET', '/api/ankify/subscriptions', user.token);

    expect(list.status).toBe(403);
    expect(await list.json()).toEqual({ message: 'Forbidden' });
  });

  describe('a sync that finishes with a card AnkiConnect refused', () => {
    let anki: FakeAnkiConnect;

    beforeEach(async () => {
      anki = await startFakeAnkiConnect('addNote', ANKI_CONNECT_INTERNAL_TEXT);
      notionPageWithOneCard();
    });

    afterEach(async () => {
      await anki.close();
    });

    const signInWithFakeAnki = async () => {
      const user = await signIn(database, 'lifetime');
      await database('ankify_clients')
        .where({ id: user.clientId })
        .update({ anki_port: anki.port });
      return user;
    };

    const expectCodedSubscription = async (
      user: { owner: number },
      response: Response
    ) => {
      const text = await response.text();
      const body = JSON.parse(text) as {
        subscription: Record<string, unknown>;
        created: number;
        errors: string[];
      };
      const stored = await database('ankify_notion_subscriptions')
        .where({ owner: user.owner })
        .first();

      expect(response.status).toBe(200);
      expect(anki.actions).toContain('addNote');
      expect(stored.last_error).toBe(
        `1 card failed: Block ${CARD_BLOCK_ID}: ${ANKI_CONNECT_INTERNAL_TEXT}`
      );
      expect(body.created).toBe(0);
      expect(body.subscription).toMatchObject({
        id: stored.id,
        notion_page_id: PAGE_WITH_ONE_CARD,
        last_error: 'sync_failed',
      });
      expect(body.errors).toEqual(['card_failed']);
      expect(text).not.toContain('7c1e-secret');
      expect(text).not.toContain(CARD_BLOCK_ID);
    };

    const subscribe = (token: string) =>
      request('POST', '/api/ankify/subscriptions', token, {
        notion_page_id: PAGE_WITH_ONE_CARD,
      });

    it('answers a repeat subscribe with the coded status, not the stored card error', async () => {
      const user = await signInWithFakeAnki();
      await subscribe(user.token);

      const again = await subscribe(user.token);

      await expectCodedSubscription(user, again);
    });

    it('answers a refresh with the coded status, not the stored card error', async () => {
      const user = await signInWithFakeAnki();
      const first = (await (await subscribe(user.token)).json()) as {
        subscription: { id: number };
      };

      const refresh = await request(
        'POST',
        `/api/ankify/subscriptions/${first.subscription.id}/refresh`,
        user.token
      );

      await expectCodedSubscription(user, refresh);
    });
  });

  describe('a sync whose AnkiWeb step fails', () => {
    let anki: FakeAnkiConnect;

    beforeEach(async () => {
      anki = await startFakeAnkiConnect('sync', ANKI_WEB_INTERNAL_TEXT);
      notionPageWithOneCard();
    });

    afterEach(async () => {
      await anki.close();
    });

    const signInWithFakeAnki = async () => {
      const user = await signIn(database, 'lifetime');
      await database('ankify_clients')
        .where({ id: user.clientId })
        .update({ anki_port: anki.port });
      return user;
    };

    const expectCodedAnkiWebFailure = async (
      route: 'subscribe' | 'refresh',
      response: Response
    ) => {
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(anki.actions).toContain('sync');
      expect(text).not.toContain('5d7a-secret');
      expect(JSON.parse(text)).toMatchObject({
        created: 1,
        errors: [],
        anki_web_sync: 'failed',
        anki_web_sync_error: 'anki_web_sync_failed',
      });
      expect(console.warn).toHaveBeenCalledWith(
        '[ankify-controller] AnkiWeb sync failed',
        { route, error: expect.stringContaining('5d7a-secret') }
      );
    };

    it('answers a subscribe with the anki_web_sync_failed code and logs the raw error', async () => {
      const user = await signInWithFakeAnki();

      const subscribe = await request(
        'POST',
        '/api/ankify/subscriptions',
        user.token,
        { notion_page_id: PAGE_WITH_ONE_CARD }
      );

      await expectCodedAnkiWebFailure('subscribe', subscribe);
    });

    it('answers a refresh with the anki_web_sync_failed code and logs the raw error', async () => {
      const user = await signInWithFakeAnki();
      const [{ id }] = await database('ankify_notion_subscriptions')
        .insert({
          owner: user.owner,
          ankify_client_id: user.clientId,
          notion_page_id: PAGE_WITH_ONE_CARD,
        })
        .returning('id');

      const refresh = await request(
        'POST',
        `/api/ankify/subscriptions/${id}/refresh`,
        user.token
      );

      await expectCodedAnkiWebFailure('refresh', refresh);
    });
  });

  describe('a review export to a Notion tracker', () => {
    let anki: FakeAnkiConnect;

    beforeEach(async () => {
      anki = await startFakeAnkiConnect('none', '');
      notionSdk.databasesRetrieve.mockResolvedValue({
        data_sources: [{ id: 'tracker-source' }],
      });
      notionSdk.dataSourcesRetrieve.mockResolvedValue({
        properties: {
          Date: { type: 'date', name: 'Date' },
          Reviews: { type: 'number', name: 'Reviews' },
        },
      });
      notionSdk.dataSourcesQuery.mockResolvedValue({ results: [] });
    });

    afterEach(async () => {
      await anki.close();
    });

    const exportReviews = async () => {
      const user = await signIn(database, 'auto_sync');
      await database('ankify_clients')
        .where({ id: user.clientId })
        .update({ anki_port: anki.port });
      return request('POST', '/api/ankify/exports/review-data', user.token, {
        database_id: 'tracker-db',
      });
    };

    it('answers a clean export with exactly the pre-code response body', async () => {
      notionSdk.pagesCreate.mockResolvedValue({});

      const response = await exportReviews();

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(
        '{"exported":2,"skipped":0,"errors":[],"totalDays":2}'
      );
    });

    it('answers days Notion refused with codes and logs the raw errors', async () => {
      notionSdk.pagesCreate
        .mockRejectedValueOnce(notionValidationError())
        .mockRejectedValueOnce(new Error(NOTION_INTERNAL_TEXT));

      const response = await exportReviews();
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(text).not.toContain('9f1c-secret');
      expect(JSON.parse(text)).toEqual({
        exported: 0,
        skipped: 0,
        errors: ['tracker_property_invalid', 'day_failed'],
        totalDays: 2,
      });
      expect(console.warn).toHaveBeenCalledWith(
        '[ankify-export] day not exported',
        expect.objectContaining({
          date: '2026-12-01',
          code: 'tracker_property_invalid',
          error: NOTION_INTERNAL_TEXT,
        })
      );
    });
  });

  it('lists sync log entries without their stored messages or payloads', async () => {
    const user = await signIn(database, 'comp');
    await database('ankify_sync_logs').insert({
      owner: user.owner,
      kind: 'dispatch',
      status: 'partial',
      message: `notion-page sync manual for ${PAGE_WITH_ONE_CARD} (created 1, updated 0, conflicts 0)`,
      payload: JSON.stringify({
        errors: [`Block ${CARD_BLOCK_ID}: ${ANKI_CONNECT_INTERNAL_TEXT}`],
      }),
      created_at: '2026-12-01T12:00:00.000Z',
    });
    const [row] = await database('ankify_sync_logs').where({
      owner: user.owner,
    });

    const logs = await request('GET', '/api/ankify/sync-logs', user.token);
    const text = await logs.text();

    expect(logs.status).toBe(200);
    expect(text).not.toContain('7c1e-secret');
    expect(text).not.toContain(CARD_BLOCK_ID);
    expect(JSON.parse(text)).toEqual([
      {
        id: row.id,
        kind: 'dispatch',
        status: 'partial',
        created_at: row.created_at,
      },
    ]);
  });

  it('answers a failed provision with coded copy and logs the raw error', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const user = await signIn(database, 'auto_sync');
    await database('ankify_clients').where({ owner: user.owner }).delete();
    docker.listContainers.mockResolvedValue([]);
    docker.createContainer.mockRejectedValue(new Error(DOCKER_INTERNAL_TEXT));

    const provision = await request('POST', '/api/ankify/clients', user.token);
    const text = await provision.text();

    expect(provision.status).toBe(500);
    expect(text).not.toContain('3f9c-secret');
    expect(JSON.parse(text)).toEqual({
      code: 'provision_failed',
      message: INTERNAL_FAULT_MESSAGE,
    });
    expect(errorSpy).toHaveBeenCalledWith(
      '[ankify-controller] unhandled provision error:',
      expect.objectContaining({ message: DOCKER_INTERNAL_TEXT })
    );
  });
});
