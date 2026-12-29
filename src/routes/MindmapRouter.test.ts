import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const mockCreate = vi.fn();
const mockList = vi.fn();
const mockDelete = vi.fn();
const mockExport = vi.fn();
const mockGetById = vi.fn();
const mockUpdate = vi.fn();
const mockCount = vi.fn();
const mockGetUserActiveSubscriptions = vi.fn();

const mockUploadFile = vi.fn().mockResolvedValue(undefined);
const mockGetPresignedUrl = vi
  .fn()
  .mockResolvedValue('https://spaces.example.com/presigned');
const mockObjectExists = vi.fn().mockResolvedValue(false);
const mockListByPrefix = vi.fn().mockResolvedValue([]);
const mockDeleteObjects = vi.fn().mockResolvedValue(undefined);
const mockStorageDelete = vi.fn().mockResolvedValue(true);
const mockUniqify = vi.fn();
const mockSaveUploadRow = vi.fn();
const mockIncrementCardUsage = vi.fn();

vi.mock('../data_layer/UploadRespository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { update: mockSaveUploadRow };
  }),
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { incrementCardUsage: mockIncrementCardUsage };
  }),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      uploadFile: mockUploadFile,
      getPresignedUrl: mockGetPresignedUrl,
      objectExists: mockObjectExists,
      listByPrefix: mockListByPrefix,
      deleteObjects: mockDeleteObjects,
      getFileContents: vi.fn().mockResolvedValue({ Body: undefined }),
      delete: mockStorageDelete,
      getContents: vi.fn(),
      uniqify: mockUniqify,
    };
  }),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/MindmapRepository', () => ({
  MindmapRepository: vi.fn().mockImplementation(function () {
    return {
      create: mockCreate,
      findById: mockGetById,
      findByUserId: mockList,
      update: mockUpdate,
      delete: mockDelete,
      countByUserId: mockCount,
    };
  }),
}));

const mockCleanupComplete = vi.fn().mockResolvedValue(undefined);
const mockCleanupRecordFailedAttempt = vi.fn().mockResolvedValue(1);

vi.mock('../data_layer/MindmapStorageCleanupRepository', () => ({
  MindmapStorageCleanupRepository: vi.fn().mockImplementation(function () {
    return {
      listPending: vi.fn().mockResolvedValue([]),
      complete: mockCleanupComplete,
      recordFailedAttempt: mockCleanupRecordFailedAttempt,
      completeObject: vi.fn().mockResolvedValue(undefined),
      recordFailedObjectAttempt: vi.fn().mockResolvedValue(1),
      isObjectReferenced: vi.fn().mockResolvedValue(false),
    };
  }),
}));

vi.mock('../services/SubscriptionService', () => ({
  __esModule: true,
  default: {
    getUserActiveSubscriptions: (...args: unknown[]) =>
      mockGetUserActiveSubscriptions(...args),
  },
}));

let mockAuthOwner: number | null = 42;
let mockAuthLocals: Record<string, unknown> = {};

vi.mock('./middleware/RequireAuthentication', () => {
  const middleware = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (mockAuthOwner == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    res.locals.owner = mockAuthOwner;
    res.locals.email = 'tester@example.com';
    res.locals.patreon = null;
    Object.assign(res.locals, mockAuthLocals);
    next();
  };
  return { __esModule: true, default: middleware };
});

process.env.SKIP_CREATE_DECK = '1';

const MAP_ID = '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b';
const OTHER_USERS_MAP_ID = '9e8d7c6b-5a49-4382-9716-0f1e2d3c4b5a';
const MISSING_MAP_ID = '00000000-0000-4000-8000-000000000000';

import { isPaying } from '../lib/isPaying';
import type {
  PopulationSkips,
  VisitorPopulation,
} from '../test/visitorPopulations';
import {
  VISITOR_AUTO_SYNC_PRODUCT_ID,
  eachVisitor,
  type ServerVisitorState,
} from '../test/visitorStates';

async function buildServer() {
  const { default: MindmapRouter } = await import('./MindmapRouter');
  const { default: ErrorHandler } = await import('./middleware/ErrorHandler');
  const app = express();
  app.use(express.json());
  app.use(MindmapRouter());
  // Mirror the server.ts error funnel so HttpCodedError thrown from use
  // cases resolves to its status here the same way it does in production.
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) {
        next();
        return;
      }
      void ErrorHandler(res, req, err);
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('MindmapRouter', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthOwner = 42;
    mockAuthLocals = {};
    mockGetUserActiveSubscriptions.mockResolvedValue([]);
    mockGetPresignedUrl.mockResolvedValue(
      'https://spaces.example.com/presigned'
    );
    mockObjectExists.mockResolvedValue(false);
    mockListByPrefix.mockResolvedValue([]);
    mockUploadFile.mockResolvedValue(undefined);
    mockStorageDelete.mockResolvedValue(true);
    mockUniqify.mockReturnValue('42-saved-mindmap.apkg');
    mockSaveUploadRow.mockResolvedValue([]);
  });

  describe('POST /api/mindmaps', () => {
    it('creates a map and returns 201', async () => {
      const map = {
        id: 'uuid-1',
        user_id: 42,
        title: 'My map',
        data: { nodes: [], edges: [] },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      mockCreate.mockResolvedValue(map);
      mockCount.mockResolvedValue(0);

      const res = await fetch(`${url}/api/mindmaps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'My map' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.id).toBe('uuid-1');
    });

    it('returns 402 when free user is at cap', async () => {
      mockCount.mockResolvedValue(3);

      const res = await fetch(`${url}/api/mindmaps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Overflow' }),
      });

      expect(res.status).toBe(402);
      const body = await res.json();
      expect(body).toEqual({
        code: 'mindmap_limit',
        message: 'Mind map limit reached (3)',
      });
    });
  });

  describe('GET /api/mindmaps', () => {
    it('returns list with access block', async () => {
      const maps = [
        {
          id: 'a',
          user_id: 42,
          title: 'Map A',
          data: { nodes: [], edges: [] },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ];
      mockList.mockResolvedValue(maps);
      mockCount.mockResolvedValue(1);

      const res = await fetch(`${url}/api/mindmaps`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.maps).toHaveLength(1);
      expect(body.access).toMatchObject({
        freeMapLimit: 3,
        maxNodesPerMap: 50,
        currentCount: 1,
      });
    });

    it('reports hasUnlimited when the user has an active Auto Sync subscription', async () => {
      const previousProductId = process.env.AUTO_SYNC_PRODUCT_ID;
      process.env.AUTO_SYNC_PRODUCT_ID = 'prod_auto_sync_test';
      mockList.mockResolvedValue([]);
      mockCount.mockResolvedValue(0);
      mockGetUserActiveSubscriptions.mockResolvedValue([
        { active: true, stripe_product_id: 'prod_auto_sync_test' },
      ]);

      try {
        const res = await fetch(`${url}/api/mindmaps`);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.access.hasUnlimited).toBe(true);
        expect(mockGetUserActiveSubscriptions).toHaveBeenCalledWith(
          'tester@example.com'
        );
      } finally {
        process.env.AUTO_SYNC_PRODUCT_ID = previousProductId;
      }
    });
  });

  describe('node cap per visitor', () => {
    const ANKIFY: ReadonlySet<VisitorPopulation> = new Set([
      'comp',
      'auto-sync',
      'lifetime',
    ]);
    const SKIPS: PopulationSkips = {
      'signed-out':
        'unreachable: RequireAuthentication on /api/mindmaps refuses a request with no session',
    };

    function nodeCapFor(state: ServerVisitorState): number | null {
      if (ANKIFY.has(state.population)) return null;
      return isPaying(state.locals) ? 250 : 50;
    }

    function graphOf(count: number) {
      return {
        nodes: Array.from({ length: count }, (_, i) => ({
          id: `n${i}`,
          label: `Node ${i}`,
        })),
        edges: [],
      };
    }

    async function saveNodes(count: number) {
      return fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: graphOf(count) }),
      });
    }

    let previousProductId: string | undefined;

    beforeEach(() => {
      previousProductId = process.env.AUTO_SYNC_PRODUCT_ID;
      process.env.AUTO_SYNC_PRODUCT_ID = VISITOR_AUTO_SYNC_PRODUCT_ID;
      mockUpdate.mockImplementation(async (id: string) => ({ id }));
    });

    afterEach(() => {
      process.env.AUTO_SYNC_PRODUCT_ID = previousProductId;
    });

    function signInAs(state: ServerVisitorState) {
      mockAuthLocals = state.locals;
      mockGetUserActiveSubscriptions.mockResolvedValue(state.subscriptions);
    }

    eachVisitor(SKIPS)(
      'saves up to the plan cap and refuses one past it for %s',
      async (_name, state) => {
        signInAs(state);
        const cap = nodeCapFor(state);

        if (cap == null) {
          const res = await saveNodes(300);
          expect(res.status).toBe(200);
          expect(mockUpdate).toHaveBeenCalledTimes(1);
          return;
        }

        expect((await saveNodes(cap)).status).toBe(200);
        const over = await saveNodes(cap + 1);
        expect(over.status).toBe(402);
        expect(await over.json()).toEqual({
          code: 'mindmap_limit',
          message: `Mind map limit reached (${cap})`,
          limit: cap,
        });
        expect(mockUpdate).toHaveBeenCalledTimes(1);
      }
    );

    it('refuses a save with more links than its nodes allow', async () => {
      const nodes = Array.from({ length: 10 }, (_, i) => ({
        id: `n${i}`,
        label: `N${i}`,
      }));
      const edges = nodes.flatMap((source) =>
        nodes
          .filter((target) => target.id !== source.id)
          .map((target) => ({ source: source.id, target: target.id }))
      );

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: { nodes, edges } }),
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('mindmap_too_many_links');
      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('lets a failed save reach the error handler, not the 402 limit body', async () => {
      mockUpdate.mockRejectedValueOnce(
        new Error('connection reset by db host')
      );

      const res = await saveNodes(1);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe('unknown');
      expect(body).not.toHaveProperty('limit');
    });

    eachVisitor(SKIPS)(
      'creates a map at the plan map cap only when %s is unlimited',
      async (_name, state) => {
        signInAs(state);
        const mapCap = isPaying(state.locals) ? 25 : 3;
        mockCount.mockResolvedValue(mapCap);
        mockCreate.mockResolvedValue({ id: 'uuid-new' });

        const res = await fetch(`${url}/api/mindmaps`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'One more' }),
        });

        expect(res.status).toBe(ANKIFY.has(state.population) ? 201 : 402);
      }
    );

    eachVisitor(SKIPS)(
      'tells the editor the node cap the save enforces for %s',
      async (_name, state) => {
        signInAs(state);
        mockList.mockResolvedValue([]);
        mockCount.mockResolvedValue(0);
        const cap = nodeCapFor(state);

        const res = await fetch(`${url}/api/mindmaps`);

        expect((await res.json()).access).toMatchObject({
          hasUnlimited: cap == null,
          maxNodesPerMap: cap ?? 50,
          canUpgrade: cap === 50,
        });
      }
    );
  });

  describe('DELETE /api/mindmaps/:id', () => {
    const ownImage = `mindmaps/42/${MAP_ID}/a.png`;

    beforeEach(() => {
      mockListByPrefix.mockReset().mockResolvedValue([]);
      mockDeleteObjects.mockReset().mockResolvedValue(undefined);
      mockCleanupComplete.mockClear();
      mockCleanupRecordFailedAttempt.mockClear();
    });

    it('deletes the map, then its images, and returns 204', async () => {
      mockDelete.mockResolvedValue(MAP_ID);
      mockListByPrefix.mockResolvedValueOnce([ownImage]);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'DELETE',
      });

      expect(res.status).toBe(204);
      expect(mockDelete).toHaveBeenCalledWith(MAP_ID, 42);
      expect(mockListByPrefix).toHaveBeenCalledWith(`mindmaps/42/${MAP_ID}/`);
      expect(mockDeleteObjects).toHaveBeenCalledWith([ownImage]);
      expect(mockDelete.mock.invocationCallOrder[0]).toBeLessThan(
        mockListByPrefix.mock.invocationCallOrder[0]
      );
      expect(mockCleanupComplete).toHaveBeenCalledWith(MAP_ID);
    });

    eachVisitor({
      'signed-out':
        'unreachable: RequireAuthentication on /api/mindmaps refuses a request with no session',
    })('deletes the map before its images for %s', async (_name, state) => {
      mockAuthLocals = state.locals;
      mockDelete.mockReset().mockResolvedValue(MAP_ID);
      const visitorImage = `mindmaps/${state.locals.owner}/${MAP_ID}/a.png`;
      mockListByPrefix.mockResolvedValueOnce([visitorImage]);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'DELETE',
      });

      expect(res.status).toBe(204);
      expect(mockDelete).toHaveBeenCalledWith(MAP_ID, state.locals.owner);
      expect(mockDelete.mock.invocationCallOrder[0]).toBeLessThan(
        mockListByPrefix.mock.invocationCallOrder[0]
      );
      expect(mockDeleteObjects).toHaveBeenCalledWith([visitorImage]);
      expect(mockCleanupComplete).toHaveBeenCalledWith(MAP_ID);
    });

    it('deletes a map named by an uppercase id and cleans up its stored prefix', async () => {
      mockDelete.mockResolvedValue(MAP_ID);
      mockListByPrefix.mockResolvedValueOnce([ownImage]);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID.toUpperCase()}`, {
        method: 'DELETE',
      });

      expect(res.status).toBe(204);
      expect(mockDelete).toHaveBeenCalledWith(MAP_ID, 42);
      expect(mockListByPrefix).toHaveBeenCalledWith(`mindmaps/42/${MAP_ID}/`);
      expect(mockDeleteObjects).toHaveBeenCalledWith([ownImage]);
      expect(mockCleanupComplete).toHaveBeenCalledWith(MAP_ID);
    });

    it('returns 204 without touching storage when no map of the caller matched', async () => {
      mockDelete.mockResolvedValue(null);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'DELETE',
      });

      expect(res.status).toBe(204);
      expect(mockListByPrefix).not.toHaveBeenCalled();
      expect(mockDeleteObjects).not.toHaveBeenCalled();
    });

    it('returns 204 and keeps the cleanup queued when storage fails after the map is gone', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockDelete.mockResolvedValue(MAP_ID);
      mockListByPrefix.mockRejectedValue(new Error('storage down'));

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'DELETE',
      });

      warn.mockRestore();
      expect(res.status).toBe(204);
      expect(mockCleanupRecordFailedAttempt).toHaveBeenCalledWith(
        MAP_ID,
        expect.any(Date)
      );
      expect(mockCleanupComplete).not.toHaveBeenCalled();
    });

    afterAll(() => {
      mockListByPrefix.mockReset().mockResolvedValue([]);
      mockDelete.mockReset();
    });

    it('fails the request and touches no storage when the map delete fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockDelete.mockRejectedValue(new Error('database down'));

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}`, {
        method: 'DELETE',
      });

      error.mockRestore();
      expect(res.status).toBe(400);
      expect(mockListByPrefix).not.toHaveBeenCalled();
      expect(mockDeleteObjects).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/mindmaps/:id/export', () => {
    const baseMap = {
      id: MAP_ID,
      user_id: 42,
      title: 'Test deck',
      data: {
        nodes: [
          { id: '1', label: 'Parent' },
          { id: '2', label: 'Child' },
        ],
        edges: [{ source: '1', target: '2' }],
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    it('returns application/octet-stream', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck' }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain(
        'application/octet-stream'
      );
    });

    it('defaults to basic card type when card_type is omitted', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck' }),
      });

      expect(res.status).toBe(200);
    });

    it('accepts card_type basic and returns a deck', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck', card_type: 'basic' }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain(
        'application/octet-stream'
      );
    });

    it('accepts card_type markmap and returns a deck', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck', card_type: 'markmap' }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain(
        'application/octet-stream'
      );
    });

    it('treats unknown card_type as basic', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck', card_type: 'unknown' }),
      });

      expect(res.status).toBe(200);
    });

    it('reports zero excluded nodes for a fully connected map', async () => {
      mockGetById.mockResolvedValue(baseMap);

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck', card_type: 'basic' }),
      });

      expect(res.headers.get('x-excluded-node-count')).toBe('0');
    });

    it('reports isolated nodes as excluded in the basic export header', async () => {
      mockGetById.mockResolvedValue({
        ...baseMap,
        data: {
          nodes: [
            { id: '1', label: 'Parent' },
            { id: '2', label: 'Child' },
            { id: '3', label: 'Orphan' },
          ],
          edges: [{ source: '1', target: '2' }],
        },
      });

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deck_name: 'Test deck', card_type: 'basic' }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('x-excluded-node-count')).toBe('1');
    });

    describe('saving the export to My decks', () => {
      const SKIPS: PopulationSkips = {
        'signed-out':
          'unreachable: RequireAuthentication on /api/mindmaps/:id/export refuses a request with no session',
      };

      let saveServer: http.Server;
      let saveUrl: string;

      beforeAll(async () => {
        ({ server: saveServer, url: saveUrl } = await buildServer());
      });

      afterAll(() => saveServer.close());

      function exportDeck(body: Record<string, unknown>) {
        return fetch(`${saveUrl}/api/mindmaps/${MAP_ID}/export`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
      }

      eachVisitor(SKIPS)(
        'stores the downloaded deck under the owner and counts no cards for %s',
        async (_name, state) => {
          mockAuthLocals = state.locals;
          mockGetUserActiveSubscriptions.mockResolvedValue(state.subscriptions);
          mockGetById.mockResolvedValue(baseMap);

          const res = await exportDeck({ deck_name: 'Test deck' });
          const downloaded = Buffer.from(await res.arrayBuffer());

          expect(res.status).toBe(200);
          expect(res.headers.get('x-saved-to-my-decks')).toBe('1');
          expect(mockUniqify).toHaveBeenCalledWith(
            expect.any(String),
            String(state.locals.owner),
            200,
            'apkg'
          );
          expect(mockUploadFile).toHaveBeenCalledWith(
            '42-saved-mindmap.apkg',
            downloaded
          );
          expect(mockSaveUploadRow).toHaveBeenCalledWith(
            state.locals.owner,
            'Test deck.apkg',
            '42-saved-mindmap.apkg',
            downloaded.byteLength / (1024 * 1024),
            'mindmap'
          );
          expect(mockIncrementCardUsage).not.toHaveBeenCalled();
        }
      );

      it('names the entry after the map title when no deck name is sent', async () => {
        mockGetById.mockResolvedValue({
          ...baseMap,
          title: 'Cell/biology: ch 1',
        });

        await exportDeck({});

        expect(mockSaveUploadRow).toHaveBeenCalledWith(
          42,
          'Cell-biology: ch 1.apkg',
          '42-saved-mindmap.apkg',
          expect.any(Number),
          'mindmap'
        );
      });

      it.each(['basic', 'cloze', 'markmap'])(
        'saves the downloaded %s deck to My decks',
        async (cardType) => {
          mockGetById.mockResolvedValue(baseMap);

          const res = await exportDeck({
            deck_name: 'Test deck',
            card_type: cardType,
          });
          const downloaded = Buffer.from(await res.arrayBuffer());

          expect(res.headers.get('x-saved-to-my-decks')).toBe('1');
          expect(mockUploadFile).toHaveBeenCalledWith(
            '42-saved-mindmap.apkg',
            downloaded
          );
        }
      );

      it('still downloads the deck when storage refuses it, and saves no row', async () => {
        mockGetById.mockResolvedValue(baseMap);
        mockUploadFile.mockRejectedValueOnce(new Error('spaces down'));

        const res = await exportDeck({ deck_name: 'Test deck' });

        expect(res.status).toBe(200);
        expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
        expect(res.headers.get('x-saved-to-my-decks')).toBeNull();
        expect(mockSaveUploadRow).not.toHaveBeenCalled();
      });

      it('removes the stored file and still downloads when the row cannot be saved', async () => {
        mockGetById.mockResolvedValue(baseMap);
        mockSaveUploadRow.mockRejectedValueOnce(new Error('db down'));

        const res = await exportDeck({ deck_name: 'Test deck' });

        expect(res.status).toBe(200);
        expect(res.headers.get('x-saved-to-my-decks')).toBeNull();
        expect(mockStorageDelete).toHaveBeenCalledWith('42-saved-mindmap.apkg');
      });

      it('saves nothing when the map is not the caller’s', async () => {
        mockGetById.mockResolvedValue(null);

        const res = await exportDeck({ deck_name: 'Test deck' });

        expect(res.status).toBe(404);
        expect(mockUploadFile).not.toHaveBeenCalled();
        expect(mockSaveUploadRow).not.toHaveBeenCalled();
      });
    });
  });

  describe('POST /api/mindmaps/:id/images', () => {
    const TINY_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );

    function pngForm() {
      const form = new FormData();
      form.append(
        'image',
        new Blob([TINY_PNG], { type: 'image/png' }),
        'test.png'
      );
      return form;
    }

    beforeEach(() => {
      const maps = [
        { id: MAP_ID, user_id: 42, data: { nodes: [], edges: [] } },
        { id: OTHER_USERS_MAP_ID, user_id: 99, data: { nodes: [], edges: [] } },
      ];
      mockGetById.mockImplementation(async (id: string, userId: number) => {
        return (
          maps.find((map) => map.id === id && map.user_id === userId) ?? null
        );
      });
    });

    it.each([
      ['a map another user owns', OTHER_USERS_MAP_ID],
      ['a map that does not exist', MISSING_MAP_ID],
    ])(
      'answers 404 and stores nothing for an upload to %s',
      async (_label, mapId) => {
        const res = await fetch(`${url}/api/mindmaps/${mapId}/images`, {
          method: 'POST',
          body: pngForm(),
        });

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          code: 'not_found',
          message: 'Mind map not found',
        });
        expect(mockGetById).toHaveBeenCalledWith(mapId, 42);
        expect(mockUploadFile).not.toHaveBeenCalled();
        expect(mockGetPresignedUrl).not.toHaveBeenCalled();
      }
    );

    it('stores the image under the uploader for their own map', async () => {
      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/images`, {
        method: 'POST',
        body: pngForm(),
      });

      expect(res.status).toBe(201);
      expect(mockGetById).toHaveBeenCalledWith(MAP_ID, 42);
      expect(mockUploadFile).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^mindmaps/42/${MAP_ID}/.+\\.png$`)),
        TINY_PNG
      );
    });

    it('stores an upload to an uppercase map id under the stored lowercase id', async () => {
      const res = await fetch(
        `${url}/api/mindmaps/${MAP_ID.toUpperCase()}/images`,
        { method: 'POST', body: pngForm() }
      );

      expect(res.status).toBe(201);
      expect(mockUploadFile).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^mindmaps/42/${MAP_ID}/.+\\.png$`)),
        TINY_PNG
      );
    });

    it('returns 201 with url, width, height for a valid PNG', async () => {
      const form = new FormData();
      form.append(
        'image',
        new Blob([TINY_PNG], { type: 'image/png' }),
        'test.png'
      );

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/images`, {
        method: 'POST',
        body: form,
      });

      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.url).toBe('https://spaces.example.com/presigned');
      expect(typeof body.width).toBe('number');
      expect(typeof body.height).toBe('number');
      expect(mockUploadFile).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^mindmaps/42/${MAP_ID}/.+\\.png$`)),
        TINY_PNG
      );
    });

    it('returns 400 when no file is provided', async () => {
      const res = await fetch(`${url}/api/mindmaps/${MAP_ID}/images`, {
        method: 'POST',
        body: new FormData(),
      });

      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/mindmaps/images/:userId/:mapId/:file', () => {
    it('returns 302 redirect when object exists in Spaces', async () => {
      mockObjectExists.mockResolvedValue(true);
      mockGetPresignedUrl.mockResolvedValue(
        'https://spaces.example.com/presigned-img'
      );

      const res = await fetch(`${url}/api/mindmaps/images/42/map-1/img.png`, {
        redirect: 'manual',
      });

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(
        'https://spaces.example.com/presigned-img'
      );
    });

    it('returns 410 when object does not exist', async () => {
      mockObjectExists.mockResolvedValue(false);

      const res = await fetch(
        `${url}/api/mindmaps/images/42/map-1/missing.png`
      );

      expect(res.status).toBe(410);
      const body = await res.json();
      expect(body.code).toBe('image_missing');
    });

    it('returns 401 when not authenticated', async () => {
      mockAuthOwner = null;

      const res = await fetch(`${url}/api/mindmaps/images/42/map-1/img.png`);

      expect(res.status).toBe(401);
    });

    it('returns 403 cross-tenant: authenticated as user 42 but requesting user 99 image', async () => {
      mockObjectExists.mockResolvedValue(true);
      mockGetPresignedUrl.mockResolvedValue(
        'https://spaces.example.com/presigned-img'
      );

      const res = await fetch(`${url}/api/mindmaps/images/99/map-1/img.png`, {
        redirect: 'manual',
      });

      expect(res.status).toBe(403);
      expect(mockObjectExists).not.toHaveBeenCalled();
      expect(mockGetPresignedUrl).not.toHaveBeenCalled();
    });

    it.each([
      ['an encoded parent segment', '42/map-1/..%2F..%2F7%2Fmap-1%2Fimg.png'],
      ['an encoded backslash', '42/map-1/..%5Cimg.png'],
      ['a zero-padded user id', '042/map-1/img.png'],
    ])('returns 403 without touching storage for %s', async (_label, path) => {
      mockObjectExists.mockResolvedValue(true);

      const res = await fetch(`${url}/api/mindmaps/images/${path}`, {
        redirect: 'manual',
      });

      expect(res.status).toBe(403);
      expect(mockObjectExists).not.toHaveBeenCalled();
      expect(mockGetPresignedUrl).not.toHaveBeenCalled();
    });
  });

  describe('a map id that is not a uuid', () => {
    const MALFORMED_IDS = ['not-a-uuid', '123', `${MAP_ID}x`, 'undefined'];
    const ROUTES: Array<[string, (id: string) => string]> = [
      ['GET', (id) => `/api/mindmaps/${id}`],
      ['PATCH', (id) => `/api/mindmaps/${id}`],
      ['DELETE', (id) => `/api/mindmaps/${id}`],
      ['POST', (id) => `/api/mindmaps/${id}/export`],
      ['POST', (id) => `/api/mindmaps/${id}/images`],
    ];
    const CASES = ROUTES.flatMap(([method, path]) =>
      MALFORMED_IDS.map((id) => [method, path(id)] as const)
    );

    it.each(CASES)(
      'answers %s %s with 404 without reading the map or storage',
      async (method, path) => {
        const consoleError = vi
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        const res = await fetch(`${url}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: method === 'GET' ? undefined : JSON.stringify({}),
        });

        expect(consoleError).not.toHaveBeenCalled();
        consoleError.mockRestore();
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({
          code: 'not_found',
          message: 'Mind map not found',
        });
        expect(mockGetById).not.toHaveBeenCalled();
        expect(mockUpdate).not.toHaveBeenCalled();
        expect(mockDelete).not.toHaveBeenCalled();
        expect(mockCount).not.toHaveBeenCalled();
        expect(mockListByPrefix).not.toHaveBeenCalled();
        expect(mockUploadFile).not.toHaveBeenCalled();
      }
    );

    it('still answers 401 to a signed-out caller', async () => {
      mockAuthOwner = null;

      const res = await fetch(`${url}/api/mindmaps/not-a-uuid`);

      expect(res.status).toBe(401);
    });

    it('reads a map whose id is an uppercase uuid', async () => {
      const upper = MAP_ID.toUpperCase();
      mockGetById.mockResolvedValue({
        id: MAP_ID,
        user_id: 42,
        data: { nodes: [], edges: [] },
      });

      const res = await fetch(`${url}/api/mindmaps/${upper}`);

      expect(res.status).toBe(200);
      expect(mockGetById).toHaveBeenCalledWith(MAP_ID, 42);
    });

    it('saves a map whose id is an uppercase uuid under the lowercase id', async () => {
      mockUpdate.mockResolvedValue({ id: MAP_ID });

      const res = await fetch(`${url}/api/mindmaps/${MAP_ID.toUpperCase()}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Renamed' }),
      });

      expect(res.status).toBe(200);
      expect(mockUpdate).toHaveBeenCalledWith(MAP_ID, 42, {
        title: 'Renamed',
      });
    });
  });
});
