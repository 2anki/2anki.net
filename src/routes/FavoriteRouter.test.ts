import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  },
}));

import FavoriteRouter from './FavoriteRouter';
import FavoritesController from '../controllers/FavoritesController';
import ErrorHandler from './middleware/ErrorHandler';

async function startServer() {
  const app = express();
  app.use(FavoriteRouter());
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      void ErrorHandler(res, req, err);
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('GET /api/favorite', () => {
  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', recordUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', recordUnhandled);
    vi.restoreAllMocks();
  });

  test('answers through ErrorHandler when listing favorites rejects', async () => {
    vi.spyOn(FavoritesController.prototype, 'getFavorites').mockRejectedValue(
      new Error('the favorites list went away')
    );
    const { server, url } = await startServer();

    try {
      const response = await fetch(`${url}/api/favorite`, {
        signal: AbortSignal.timeout(2000),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        code: 'unknown',
        message: 'the favorites list went away',
      });
      expect(unhandled).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('sends the favorites the controller lists', async () => {
    vi.spyOn(FavoritesController.prototype, 'getFavorites').mockImplementation(
      async (_req, res) => {
        res.json([{ id: 'page-1' }]);
      }
    );
    const { server, url } = await startServer();

    try {
      const response = await fetch(`${url}/api/favorite`, {
        signal: AbortSignal.timeout(2000),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([{ id: 'page-1' }]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
