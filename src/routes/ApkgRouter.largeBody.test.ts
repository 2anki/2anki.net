import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const seenEdits = vi.hoisted(
  (): Array<{ key: string; fieldLength: number }> => []
);

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../controllers/ApkgController', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      downloadEdited: (req: express.Request, res: express.Response) => {
        seenEdits.push({
          key: String(req.params.key),
          fieldLength: req.body.edits[0].fields[0].value.length,
        });
        res.status(200).json({ ok: true });
      },
    };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 7;
    next();
  },
}));

import ApkgRouter from './ApkgRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';

const TWO_MB_FIELD = 'x'.repeat(2 * 1024 * 1024);

describe('POST /api/apkg/:key/download-edited behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(ApkgRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  it('hands a signed-in 2 MB edit list to the handler, parsed', async () => {
    const res = await fetch(`${baseUrl}/api/apkg/deck-key/download-edited`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        edits: [
          {
            cardId: 1,
            fields: [{ index: 0, value: TWO_MB_FIELD }],
            deleted: false,
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(seenEdits).toEqual([
      { key: 'deck-key', fieldLength: TWO_MB_FIELD.length },
    ]);
  });
});
