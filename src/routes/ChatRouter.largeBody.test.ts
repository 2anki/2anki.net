import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const seenMessageLengths = vi.hoisted((): number[] => []);

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/claude/ClaudeService', () => ({
  getAnthropicClient: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../controllers/ChatController', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      sendMessage: (req: express.Request, res: express.Response) => {
        seenMessageLengths.push(req.body.message.length);
        res.status(200).json({ ok: true });
      },
      regenerateMessage: (_req: express.Request, res: express.Response) => {
        res.status(200).end();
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
    res.locals.owner = 42;
    res.locals.patreon = false;
    res.locals.subscriber = true;
    next();
  },
}));

import ChatRouter from './ChatRouter';
import {
  CHAT_MESSAGE_PATH,
  defaultJsonBody,
} from './middleware/jsonBodyLimits';

const TWO_MB_MESSAGE = 'x'.repeat(2 * 1024 * 1024);

describe('POST /api/chat/message behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(ChatRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  it('hands a paying caller a 2 MB message to the handler, parsed', async () => {
    const res = await fetch(`${baseUrl}${CHAT_MESSAGE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: TWO_MB_MESSAGE }),
    });
    expect(res.status).toBe(200);
    expect(seenMessageLengths).toEqual([TWO_MB_MESSAGE.length]);
  });
});
