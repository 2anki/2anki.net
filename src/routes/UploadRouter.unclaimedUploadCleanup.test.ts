import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import UploadRouter from './UploadRouter';
import { ALLOWED_ORIGINS } from '../lib/constants';
import { ANONYMOUS_CARD_CAP } from '../lib/limits';
import { runUploadGenerationInWorker } from '../usecases/uploads/worker';
import { conversionChildInProcess } from '../test/fakes/conversionChildInProcess';

function markdownDeck(cardCount: number): Blob {
  const lines = Array.from(
    { length: cardCount },
    (_, i) => `- Question ${i}\n  - Answer ${i}`
  );
  return new Blob([lines.join('\n')]);
}

describe('POST /api/upload/file answered before a hand-off', () => {
  let uploadDir: string;
  let workspaceDir: string;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-unclaimed-'));
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-workspace-'));
    vi.stubEnv('UPLOAD_BASE', uploadDir);
    vi.stubEnv('SPACES_ENDPOINT', 'https://spaces.example.test');
    vi.stubEnv('SKIP_CREATE_DECK', 'true');
    const app = express();
    app.use(cookieParser());
    app.use(UploadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  const unhandled: unknown[] = [];
  const recordUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeEach(() => {
    vi.stubEnv('WORKSPACE_BASE', workspaceDir);
    conversionChildInProcess(undefined, runUploadGenerationInWorker);
    unhandled.length = 0;
    process.on('unhandledRejection', recordUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', recordUnhandled);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    fs.rmSync(uploadDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });

  function upload(file: Blob, filename: string) {
    const body = new FormData();
    body.append('pakker', file, filename);
    return fetch(`${baseUrl}/api/upload/file`, {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGINS[0] },
      body,
      redirect: 'manual',
    });
  }

  it('answers 400 for a Pages file and leaves nothing in the upload directory', async () => {
    const response = await upload(new Blob(['not a deck']), 'notes.pages');

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("We can't read Pages files");
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
  });

  it('redirects a signed-out deck over the card cap to the limit page and leaves nothing behind', async () => {
    const cardCount = ANONYMOUS_CARD_CAP + 19;

    const response = await upload(markdownDeck(cardCount), 'notes.md');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      `/limit?kind=anonymous&cards=${cardCount}`
    );
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
  });

  it('answers a 5xx when the conversion cannot start and leaves nothing behind', async () => {
    const notADirectory = path.join(workspaceDir, 'occupied');
    fs.writeFileSync(notADirectory, 'a file where the workspace should go');
    vi.stubEnv('WORKSPACE_BASE', path.join(notADirectory, 'workspaces'));

    const response = await upload(markdownDeck(2), 'notes.md');

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.json()).toEqual({
      code: 'unknown',
      message: expect.stringContaining('Something broke on our end'),
    });
    await vi.waitFor(() => {
      expect(fs.readdirSync(uploadDir)).toEqual([]);
    });
    expect(unhandled).toEqual([]);
  });
});
