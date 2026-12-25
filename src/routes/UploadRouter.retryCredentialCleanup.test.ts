import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import UploadRouter from './UploadRouter';
import { ALLOWED_ORIGINS } from '../lib/constants';

const RETRY_UPLOAD_DIR = '/tmp';

function tempFilesHolding(marker: string): string[] {
  return fs
    .readdirSync(RETRY_UPLOAD_DIR)
    .map((name) => path.join(RETRY_UPLOAD_DIR, name))
    .filter((entry) => {
      try {
        const stat = fs.lstatSync(entry);
        return (
          stat.isFile() &&
          stat.size === marker.length &&
          fs.readFileSync(entry, 'utf8') === marker
        );
      } catch {
        return false;
      }
    });
}

describe('POST /api/upload/retry-with-credential refused before the retry', () => {
  let uploadDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-unclaimed-'));
    vi.stubEnv('UPLOAD_BASE', uploadDir);
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    const app = express();
    app.use(cookieParser());
    app.use(UploadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('answers 400 for a PDF sent with no credential and removes the uploaded file', async () => {
    const marker = `retry-upload-${randomUUID()}`;
    const body = new FormData();
    body.append('file', new Blob([marker]), 'locked.pdf');

    const response = await fetch(
      `${baseUrl}/api/upload/retry-with-credential`,
      {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGINS[0] },
        body,
      }
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'needs_password',
      message: 'Invalid credential.',
    });
    await vi.waitFor(() => {
      expect(tempFilesHolding(marker)).toEqual([]);
    });
  });
});
