import { vi } from 'vitest';
import type express from 'express';
import knex, { Knex } from 'knex';

const connection = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('../data_layer', async () => ({
  ...(await vi.importActual<typeof import('../data_layer')>('../data_layer')),
  getDatabase: () => connection.db,
}));
vi.mock('../lib/conversionPool', () => ({
  __esModule: true,
  runConversion: vi.fn(() => new Promise(() => {})),
}));
vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import NotionController from './NotionController';
import type NotionService from '../services/NotionService';
import { runConversion } from '../lib/conversionPool';
import JobRepository from '../data_layer/JobRepository';

const OWNER = '42';
const RUNNING_PAGE = 'page-running';
const SECOND_PAGE = 'page-second';
const NATIVE_APP = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';

function respond(locals: Record<string, unknown>) {
  let status = 0;
  let body: unknown = null;
  const res = {
    locals: { owner: OWNER, ...locals },
    headersSent: false,
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (payload: unknown) => {
      body = payload;
      return res;
    },
    set: () => res,
    send: () => res,
  };
  return {
    res: res as unknown as express.Response,
    status: () => status,
    body: () => body,
  };
}

function convertRequest(
  pageId: string,
  extra: { userAgent?: string; source?: string } = {}
) {
  return {
    body: {
      id: pageId,
      type: 'page',
      title: 'Deck',
      ...(extra.source == null ? {} : { source: extra.source }),
    },
    headers: extra.userAgent == null ? {} : { 'user-agent': extra.userAgent },
    cookies: {},
  } as unknown as express.Request;
}

describe('POST /api/notion/convert while another conversion runs', () => {
  let db: Knex;
  let controller: NotionController;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    connection.db = db;
    await db.schema.createTable('jobs', (t) => {
      t.increments('id');
      t.string('owner').notNullable();
      t.string('object_id').notNullable();
      t.string('title');
      t.string('type');
      t.string('status');
      t.timestamp('created_at').defaultTo(db.fn.now());
      t.timestamp('last_edited_time');
      t.timestamp('started_at');
      t.string('job_reason_failure');
      t.integer('card_count');
      t.text('conversion_report');
      t.unique(['object_id', 'owner']);
    });
    await db.schema.createTable('users', (t) => {
      t.increments('id');
      t.integer('cards_used_this_month');
      t.timestamp('cards_month_started_at');
      t.boolean('disposable_email');
    });
    await db('jobs').insert({
      owner: OWNER,
      object_id: RUNNING_PAGE,
      title: 'Deck',
      type: 'page',
      status: 'started',
      last_edited_time: new Date(),
    });
    controller = new NotionController({
      getNotionAPI: vi.fn(),
    } as unknown as NotionService);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.destroy();
  });

  const jobRows = () =>
    db('jobs').where({ owner: OWNER }).select('object_id', 'status');

  it('refuses a free user up front with a coded error and creates no job', async () => {
    const response = respond({});

    await controller.convert(convertRequest(SECOND_PAGE), response.res);

    expect(response.status()).toBe(402);
    expect(response.body()).toEqual({
      reason: 'free_plan_one_at_a_time',
      code: 'free_plan_one_at_a_time',
    });
    expect(await jobRows()).toEqual([
      { object_id: RUNNING_PAGE, status: 'started' },
    ]);
    expect(runConversion).not.toHaveBeenCalled();
  });

  it('refuses the native app the same way, so its 402 handling is unchanged', async () => {
    const response = respond({});

    await controller.convert(
      convertRequest(SECOND_PAGE, { userAgent: NATIVE_APP, source: 'app' }),
      response.res
    );

    expect(response.status()).toBe(402);
    expect(response.body()).toMatchObject({
      reason: 'free_plan_one_at_a_time',
    });
    expect(await jobRows()).toEqual([
      { object_id: RUNNING_PAGE, status: 'started' },
    ]);
  });

  it('leaves a failed page failed when a free user retries it while another runs', async () => {
    await db('jobs').insert({
      owner: OWNER,
      object_id: SECOND_PAGE,
      title: 'Deck',
      type: 'page',
      status: 'failed',
      last_edited_time: new Date(),
    });
    const response = respond({});

    await controller.convert(convertRequest(SECOND_PAGE), response.res);

    expect(response.status()).toBe(402);
    expect(response.body()).toMatchObject({
      code: 'free_plan_one_at_a_time',
    });
    expect(await jobRows()).toEqual(
      expect.arrayContaining([
        { object_id: RUNNING_PAGE, status: 'started' },
        { object_id: SECOND_PAGE, status: 'failed' },
      ])
    );
    expect(runConversion).not.toHaveBeenCalled();
  });

  it('still answers 409 when a free user converts the page that is already running', async () => {
    const response = respond({});

    await controller.convert(convertRequest(RUNNING_PAGE), response.res);

    expect(response.status()).toBe(409);
    expect(response.body()).toEqual({ reason: 'already_in_progress' });
    expect(await jobRows()).toEqual([
      { object_id: RUNNING_PAGE, status: 'started' },
    ]);
  });

  it('lets a free user start a page once the running one has finished', async () => {
    await db('jobs').where({ object_id: RUNNING_PAGE }).update({
      status: 'done',
    });
    const response = respond({});

    await controller.convert(convertRequest(SECOND_PAGE), response.res);

    expect(response.status()).toBe(202);
    expect(await jobRows()).toEqual(
      expect.arrayContaining([{ object_id: SECOND_PAGE, status: 'started' }])
    );
  });

  it.each([
    ['subscriber', { subscriber: true }],
    ['lifetime', { patreon: true }],
    ['pass holder', { subscriber: true, passKind: 'semester' }],
    ['Auto Sync comp', { ankify_access: true }],
  ])(
    'starts a second conversion for a %s, as before',
    async (_plan, locals) => {
      const response = respond(locals);

      await controller.convert(convertRequest(SECOND_PAGE), response.res);

      expect(response.status()).toBe(202);
      expect(await jobRows()).toEqual(
        expect.arrayContaining([
          { object_id: RUNNING_PAGE, status: 'started' },
          { object_id: SECOND_PAGE, status: 'started' },
        ])
      );
    }
  );

  it('answers 500 and starts nothing when the room check fails', async () => {
    vi.spyOn(
      JobRepository.prototype,
      'countOtherActiveJobsByOwner'
    ).mockRejectedValue(new Error('connection reset'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = respond({});

    await controller.convert(convertRequest(SECOND_PAGE), response.res);

    expect(response.status()).toBe(500);
    expect(await jobRows()).toEqual([
      { object_id: RUNNING_PAGE, status: 'started' },
    ]);
    expect(runConversion).not.toHaveBeenCalled();
  });
});
