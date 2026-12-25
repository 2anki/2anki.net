import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

const notionSdk = vi.hoisted(() => ({
  blocksChildrenList: vi.fn(),
  pagesRetrieve: vi.fn(),
}));

vi.mock('@notionhq/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@notionhq/client')>();
  return {
    ...actual,
    Client: vi.fn(function () {
      return {
        blocks: { children: { list: notionSdk.blocksChildrenList } },
        pages: { retrieve: notionSdk.pagesRetrieve },
      };
    }),
  };
});

import AnkifyController from './AnkifyController';
import ErrorHandler from '../routes/middleware/ErrorHandler';
import { UNMAPPED_NOTION_ERROR_MESSAGE } from '../lib/notion/toNotionUploadError';
import { SyncNotionPageToRacUseCase } from '../usecases/ankify/SyncNotionPageToRacUseCase';
import { notionBlockChildrenFetcherFactory } from '../services/ankify/notionBlockChildrenFetcher';
import { buildNotionPageMetaFetcher } from '../services/ankify/buildNotionPageMetaFetcher';
import type {
  AnkifyClient,
  AnkifyNotionSubscription,
} from '../entities/ankify';
import type { AnkiConnectClient } from '../services/ankify/AnkiConnectClient';

type SyncUseCaseArgs = ConstructorParameters<typeof SyncNotionPageToRacUseCase>;

const OWNER = 42;
const INTERNAL_TEXT =
  'Restricted from accessing this resource. internal-shard-7 request_id 9f1c-secret';

const restrictedError = () =>
  new APIResponseError({
    code: APIErrorCode.RestrictedResource,
    status: 403,
    message: INTERNAL_TEXT,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c-secret',
  });

const activeClient: AnkifyClient = {
  id: 1,
  owner: OWNER,
  container_id: 'c',
  container_name: null,
  anki_port: 20000,
  vnc_port: 21000,
  novnc_port: 22000,
  anki_connect_api_key: null,
  status: 'active',
  created_at: new Date(),
  last_active_at: new Date(),
};

const subscription: AnkifyNotionSubscription = {
  id: 9,
  owner: OWNER,
  ankify_client_id: 1,
  notion_page_id: 'page-id',
  notion_page_title: null,
  notion_page_url: null,
  notion_page_icon: null,
  target_deck: null,
  enabled: true,
  last_polled_at: null,
  last_synced_at: null,
  last_error: null,
  created_at: new Date(),
  updated_at: new Date(),
};

const buildSyncUseCase = () =>
  new SyncNotionPageToRacUseCase(
    {
      findActiveByOwner: vi.fn(async () => activeClient),
      touchLastActiveAt: vi.fn(async () => undefined),
    } as unknown as SyncUseCaseArgs[0],
    {} as SyncUseCaseArgs[1],
    {} as SyncUseCaseArgs[2],
    {
      upsert: vi.fn(async () => subscription),
      recordPoll: vi.fn(async () => undefined),
      setEnabled: vi.fn(async () => undefined),
      recordObjectType: vi.fn(async () => undefined),
      runSyncExclusively: vi.fn(
        async <T>(_subscriptionId: number, sync: () => Promise<T>) => ({
          acquired: true as const,
          value: await sync(),
        })
      ),
    } as unknown as SyncUseCaseArgs[3],
    { log: vi.fn(async () => undefined) } as unknown as SyncUseCaseArgs[4],
    {
      getNotionToken: vi.fn(async () => 'notion-token'),
      markTokenInvalid: vi.fn(async () => undefined),
    } as unknown as SyncUseCaseArgs[5],
    () => ({ ping: vi.fn(async () => 6) }) as unknown as AnkiConnectClient,
    notionBlockChildrenFetcherFactory,
    buildNotionPageMetaFetcher
  );

const buildController = () => {
  const stubs: unknown[] = Array.from({ length: 35 }, () => ({}));
  stubs[10] = buildSyncUseCase();
  return new AnkifyController(
    ...(stubs as ConstructorParameters<typeof AnkifyController>)
  );
};

describe('POST /api/ankify/subscriptions when Notion restricts the page', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const controller = buildController();
    const app = express();
    app.use(express.json());
    app.post('/api/ankify/subscriptions', (req, res, next) => {
      res.locals.owner = OWNER;
      controller.subscribeNotionPage(req, res).catch(next);
    });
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

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    notionSdk.blocksChildrenList.mockReset();
    notionSdk.pagesRetrieve.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers a restricted_resource walk with 400 unknown, not a 403 the web reads as no Auto Sync', async () => {
    notionSdk.pagesRetrieve.mockRejectedValue(restrictedError());
    notionSdk.blocksChildrenList.mockRejectedValue(restrictedError());

    const res = await fetch(`${baseUrl}/api/ankify/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notion_page_id: 'page-id' }),
    });
    const body = (await res.json()) as unknown;

    expect(notionSdk.blocksChildrenList).toHaveBeenCalled();
    expect(res.status).toBe(400);
    expect(body).toEqual({
      code: 'unknown',
      message: UNMAPPED_NOTION_ERROR_MESSAGE,
    });
    expect(JSON.stringify(body)).not.toContain('internal-shard-7');
  });
});
