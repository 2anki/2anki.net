import http from 'node:http';
import type { AddressInfo } from 'node:net';
import cookieParser from 'cookie-parser';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AiPreviewResumeController } from '../../controllers/Upload/AiPreviewResumeController';
import { ClaimHeldDeckController } from '../../controllers/Upload/ClaimHeldDeckController';
import { HeldDeckPassClaimController } from '../../controllers/Upload/HeldDeckPassClaimController';
import { ConversionTimedOutError } from '../../lib/workerTermination';
import ErrorHandler from './ErrorHandler';

const stoppedUseCase = {
  execute: () => Promise.reject(new ConversionTimedOutError(840_000)),
} as never;

const routes: [string, express.RequestHandler][] = [
  [
    'a held deck claimed with a pass',
    (req, res) =>
      new HeldDeckPassClaimController(stoppedUseCase).claim(req, res),
  ],
  [
    'an AI preview resumed with a pass',
    (req, res) =>
      new AiPreviewResumeController(stoppedUseCase).resume(req, res),
  ],
  [
    'a held deck claimed by a signed-in account',
    (req, res) => new ClaimHeldDeckController(stoppedUseCase).claim(req, res),
  ],
];

describe('a deck build stopped at the run limit', () => {
  let server: http.Server;

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((resolve) => server.close(resolve));
  });

  it.each(routes)(
    'answers %s with the time-budget message',
    async (_name, route) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
      const app = express();
      app.use(cookieParser());
      app.use((_req, res, next) => {
        res.locals.anonymousPassId = 7;
        res.locals.owner = 42;
        next();
      });
      app.post('/', route);
      app.use(
        (
          err: Error,
          req: express.Request,
          res: express.Response,
          _next: express.NextFunction
        ) => ErrorHandler(res, req, err)
      );
      server = app.listen(0);
      const { port } = server.address() as AddressInfo;

      const response = await fetch(`http://127.0.0.1:${port}/`, {
        method: 'POST',
        headers: { Cookie: 'anon_id=11111111-1111-4111-8111-111111111111' },
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        code: 'worker_timeout',
        message:
          'This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images.',
      });
    }
  );
});
