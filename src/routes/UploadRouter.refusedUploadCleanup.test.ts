import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import UploadRouter from './UploadRouter';
import { ALLOWED_ORIGINS } from '../lib/constants';

describe('POST /api/upload/file refused before conversion', () => {
  let uploadDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-refused-'));
    vi.stubEnv('UPLOAD_BASE', uploadDir);
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    const app = express();
    app.use(cookieParser());
    app.use(UploadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('answers 400 for a Pages file and leaves nothing in the upload directory', async () => {
    const body = new FormData();
    body.append('pakker', new Blob(['not a deck']), 'notes.pages');

    const response = await fetch(`${baseUrl}/api/upload/file`, {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGINS[0] },
      body,
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("We can't read Pages files");
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
  });
});
