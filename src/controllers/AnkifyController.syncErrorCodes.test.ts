import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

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

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import AnkifyController from './AnkifyController';
import ErrorHandler from '../routes/middleware/ErrorHandler';
import { SyncNotionPageToRacUseCase } from '../usecases/ankify/SyncNotionPageToRacUseCase';
import { RefreshAnkifySubscriptionUseCase } from '../usecases/ankify/RefreshAnkifySubscriptionUseCase';
import { notionBlockChildrenFetcherFactory } from '../services/ankify/notionBlockChildrenFetcher';
import { buildNotionPageMetaFetcher } from '../services/ankify/buildNotionPageMetaFetcher';
import type {
  AnkifyClient,
  AnkifyNotionSubscription,
} from '../entities/ankify';
import type { AnkiConnectClient } from '../services/ankify/AnkiConnectClient';
import type { AnkifyMediaFetcher } from '../usecases/ankify/SyncNotionPageToRacUseCase';

type SyncUseCaseArgs = ConstructorParameters<typeof SyncNotionPageToRacUseCase>;

const OWNER = 42;
const PAGE_ID = 'page-id';
const TOGGLE_ID = 'toggle-block-5c1e';
const IMAGE_ID = 'image-block-77aa';
const MARKER = 'upstream-marker request_id 9f1c-secret';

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
  notion_page_id: PAGE_ID,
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

const richText = (text: string) => [
  {
    type: 'text',
    plain_text: text,
    text: { content: text, link: null },
    annotations: {
      bold: false,
      italic: false,
      strikethrough: false,
      underline: false,
      code: false,
      color: 'default',
    },
    href: null,
  },
];

const toggleBlock = {
  object: 'block',
  id: TOGGLE_ID,
  type: 'toggle',
  has_children: true,
  last_edited_time: '2026-12-20T10:00:00.000Z',
  toggle: { rich_text: richText('What is ATP?'), color: 'default' },
};

const paragraphBlock = {
  object: 'block',
  id: 'paragraph-block-1',
  type: 'paragraph',
  has_children: false,
  last_edited_time: '2026-12-20T10:00:00.000Z',
  paragraph: { rich_text: richText('Energy currency'), color: 'default' },
};

const imageBlock = {
  object: 'block',
  id: IMAGE_ID,
  type: 'image',
  has_children: false,
  last_edited_time: '2026-12-20T10:00:00.000Z',
  image: {
    type: 'file',
    file: { url: 'https://prod-files.notion.so/atp.png?signed=1' },
    caption: [],
  },
};

const listResponse = (results: unknown[]) => ({
  object: 'list',
  results,
  has_more: false,
  next_cursor: null,
});

const stubNotionPage = (toggleChildren: unknown[]) => {
  notionSdk.pagesRetrieve.mockResolvedValue({
    object: 'page',
    id: PAGE_ID,
    url: 'https://www.notion.so/page-id',
    icon: null,
    last_edited_time: '2026-12-20T10:00:00.000Z',
    properties: { title: { type: 'title', title: richText('Biology') } },
  });
  notionSdk.blocksChildrenList.mockImplementation(
    async ({ block_id }: { block_id: string }) =>
      listResponse(block_id === TOGGLE_ID ? toggleChildren : [toggleBlock])
  );
};

const ankiConnect = {
  ping: vi.fn(async () => 6),
  createDeck: vi.fn(async () => 1),
  addNote: vi.fn(async () => 7),
  notesInfo: vi.fn(async () => []),
  changeDeck: vi.fn(async () => null),
  updateNoteFields: vi.fn(async () => null),
  sync: vi.fn(async () => null),
  modelNames: vi.fn(async () => [] as string[]),
  getMediaFilesNames: vi.fn(async () => [] as string[]),
  createModel: vi.fn(async () => ({ id: 1 })),
  updateModelStyling: vi.fn(async () => null),
  updateModelTemplates: vi.fn(async () => null),
  storeMediaFile: vi.fn(async () => 'stored.png'),
  apiReflect: vi.fn(async () => [] as string[]),
  notesModTime: vi.fn(async () => [] as { noteId: number; mod: number }[]),
  multi: vi.fn(async () => [] as unknown[]),
};

const mediaFetcher = vi.fn<AnkifyMediaFetcher>();

const buildSyncUseCase = () =>
  new SyncNotionPageToRacUseCase(
    {
      findActiveByOwner: vi.fn(async () => activeClient),
      touchLastActiveAt: vi.fn(async () => undefined),
    } as unknown as SyncUseCaseArgs[0],
    {
      findBySourceId: vi.fn(async () => null),
      findBySourceIds: vi.fn(async () => []),
      upsert: vi.fn(async () => undefined),
      updateContentHash: vi.fn(async () => undefined),
      listByClient: vi.fn(async () => []),
    } as unknown as SyncUseCaseArgs[1],
    {
      hasPending: vi.fn(async () => false),
      pendingSourceIds: vi.fn(async () => new Set<string>()),
      recordOrFindPending: vi.fn(async () => undefined),
    } as unknown as SyncUseCaseArgs[2],
    {
      upsert: vi.fn(async () => subscription),
      findById: vi.fn(async () => subscription),
      findByOwnerAndPageId: vi.fn(async () => subscription),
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
    () => ankiConnect as unknown as AnkiConnectClient,
    notionBlockChildrenFetcherFactory,
    buildNotionPageMetaFetcher,
    mediaFetcher
  );

const buildController = () => {
  const syncUseCase = buildSyncUseCase();
  const stubs: unknown[] = Array.from({ length: 35 }, () => ({}));
  stubs[10] = syncUseCase;
  stubs[13] = new RefreshAnkifySubscriptionUseCase(
    {
      findById: vi.fn(async () => subscription),
    } as unknown as ConstructorParameters<
      typeof RefreshAnkifySubscriptionUseCase
    >[0],
    syncUseCase,
    0
  );
  return new AnkifyController(
    ...(stubs as ConstructorParameters<typeof AnkifyController>)
  );
};

const ROUTES = [
  ['subscribe', '/api/ankify/subscriptions'],
  ['refresh', `/api/ankify/subscriptions/${subscription.id}/refresh`],
] as const;

describe('Ankify subscribe and refresh per-card errors', () => {
  let server: http.Server;
  let baseUrl: string;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    const controller = buildController();
    const app = express();
    app.use(express.json());
    app.post('/api/ankify/subscriptions', (req, res, next) => {
      res.locals.owner = OWNER;
      controller.subscribeNotionPage(req, res).catch(next);
    });
    app.post('/api/ankify/subscriptions/:id/refresh', (req, res, next) => {
      res.locals.owner = OWNER;
      controller.refreshSubscription(req, res).catch(next);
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
    mediaFetcher.mockReset();
    ankiConnect.addNote.mockReset();
    ankiConnect.addNote.mockResolvedValue(7);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const send = async (path: string) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notion_page_id: PAGE_ID }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  const expectNoUpstreamDetail = (body: unknown) => {
    const text = JSON.stringify(body);
    expect(text).not.toContain('upstream-marker');
    expect(text).not.toContain('9f1c-secret');
    expect(text).not.toContain(TOGGLE_ID);
    expect(text).not.toContain(IMAGE_ID);
  };

  it.each(ROUTES)(
    '%s answers a card Anki refused with the card_failed code, not its text',
    async (route, path) => {
      stubNotionPage([paragraphBlock]);
      ankiConnect.addNote.mockRejectedValue(new Error(MARKER));

      const { status, body } = await send(path);

      expect(status).toBe(200);
      expect(body).toMatchObject({ created: 0, errors: ['card_failed'] });
      expectNoUpstreamDetail(body);
      expect(warn).toHaveBeenCalledWith(
        '[ankify-controller] sync answered with card errors',
        { route, codes: ['card_failed'] }
      );
    }
  );

  it.each(ROUTES)(
    '%s answers an image download failure with the media_failed code, not its text',
    async (route, path) => {
      stubNotionPage([paragraphBlock, imageBlock]);
      mediaFetcher.mockRejectedValue(new Error(MARKER));

      const { status, body } = await send(path);

      expect(status).toBe(200);
      expect(body).toMatchObject({ created: 1, errors: ['media_failed'] });
      expectNoUpstreamDetail(body);
      expect(warn).toHaveBeenCalledWith(
        '[ankify-controller] sync answered with card errors',
        { route, codes: ['media_failed'] }
      );
    }
  );

  it.each(ROUTES)(
    '%s answers a clean sync with an empty errors list and logs nothing',
    async (_route, path) => {
      stubNotionPage([paragraphBlock]);

      const { status, body } = await send(path);

      expect(status).toBe(200);
      expect(body).toMatchObject({ created: 1, errors: [] });
      expect(warn).not.toHaveBeenCalledWith(
        '[ankify-controller] sync answered with card errors',
        expect.anything()
      );
    }
  );
});
