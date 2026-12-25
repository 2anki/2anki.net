import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import UploadRouter from './UploadRouter';
import { ALLOWED_ORIGINS } from '../lib/constants';
import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';

describe('POST /api/upload/file with more form fields than the cap', () => {
  let uploadDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-field-cap-'));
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

  it('answers a signed-out upload with too_many_fields and keeps no file', async () => {
    const body = new FormData();
    body.append('pakker', new Blob(['- Question\n  - Answer']), 'notes.md');
    for (let index = 0; index <= MAX_FORM_FIELDS; index += 1) {
      body.append(`setting-${index}`, 'on');
    }

    const response = await fetch(`${baseUrl}/api/upload/file`, {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGINS[0] },
      body,
      redirect: 'manual',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      code: 'too_many_fields',
      message: `That upload sent more than ${MAX_FORM_FIELDS} form fields, so nothing was converted. Send the file again with fewer fields.`,
    });
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
  });
});
