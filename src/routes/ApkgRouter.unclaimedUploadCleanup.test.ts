import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import { ALLOWED_ORIGINS } from '../lib/constants';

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
    res.locals.owner = 7;
    next();
  },
}));

import ApkgRouter from './ApkgRouter';

describe('POST /api/apkg/import refused before the import starts', () => {
  let uploadDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apkg-unclaimed-'));
    vi.stubEnv('UPLOAD_BASE', uploadDir);
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    const app = express();
    app.use(cookieParser());
    app.use(ApkgRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('answers 400 for a file that is not an .apkg and leaves nothing in the upload directory', async () => {
    const body = new FormData();
    body.append('file', new Blob(['not a deck']), 'notes.txt');

    const response = await fetch(`${baseUrl}/api/apkg/import`, {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGINS[0] },
      body,
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: 'File must be an .apkg file.',
    });
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
  });
});
