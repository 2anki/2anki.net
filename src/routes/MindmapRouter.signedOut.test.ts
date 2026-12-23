import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const mockRepoCall = vi.fn();
const mockStorageCall = vi.fn();

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'then') {
            return undefined;
          }
          return (...args: unknown[]) => mockStorageCall(prop, ...args);
        },
      }
    );
  }),
}));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/MindmapRepository', () => ({
  MindmapRepository: vi.fn().mockImplementation(function () {
    return new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'then') {
            return undefined;
          }
          return (...args: unknown[]) => mockRepoCall(prop, ...args);
        },
      }
    );
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (_req: express.Request, res: express.Response) => {
    res.status(401).json({ message: 'Authentication required' });
  },
}));

const MAP_ID = '11111111-1111-4111-8111-111111111111';

async function buildServer() {
  const { default: MindmapRouter } = await import('./MindmapRouter');
  const app = express();
  app.use(express.json());
  app.use(MindmapRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('MindmapRouter for a signed-out caller', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['GET', '/api/mindmaps'],
    ['POST', '/api/mindmaps'],
    ['GET', `/api/mindmaps/${MAP_ID}`],
    ['PATCH', `/api/mindmaps/${MAP_ID}`],
    ['DELETE', `/api/mindmaps/${MAP_ID}`],
    ['POST', `/api/mindmaps/${MAP_ID}/export`],
    ['POST', `/api/mindmaps/${MAP_ID}/images`],
    ['GET', `/api/mindmaps/images/42/${MAP_ID}/a.png`],
  ])(
    'refuses %s %s with 401 before reading the map or storage',
    async (method, path) => {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify({}),
      });

      expect(res.status).toBe(401);
      expect(mockRepoCall).not.toHaveBeenCalled();
      expect(mockStorageCall).not.toHaveBeenCalled();
    }
  );
});
