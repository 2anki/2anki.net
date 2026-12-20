import { vi } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

vi.mock('../lib/storage/StorageHandler', () => ({
  default: class {
    getFileStream = vi.fn();
  },
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import DownloadRouter from './DownloadRouter';
import { securityHeaders } from './middleware/securityHeaders';

describe('DownloadRouter single deck download over HTTP', () => {
  const WORKSPACE_ID = '6f1c2a52-3b0e-4b7a-9d55-0c5e8f2a1b01';
  let workspaceBase: string;
  let workspace: string;
  let server: http.Server;
  let url: string;

  beforeEach(async () => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-local-file-'));
    workspace = path.join(workspaceBase, WORKSPACE_ID);
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'deck.apkg'), 'deck-bytes');
    fs.writeFileSync(path.join(workspace, 'Ünï "deck".apkg'), 'named-deck');
    process.env.WORKSPACE_BASE = workspaceBase;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = express();
    app.use(securityHeaders);
    app.use(DownloadRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(workspaceBase, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('sends the deck bytes as an attachment the browser will not sniff', async () => {
    const res = await fetch(`${url}/download/${WORKSPACE_ID}/deck.apkg`);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('deck-bytes');
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="deck.apkg"; filename*=UTF-8''deck.apkg`
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('keeps a non-ASCII deck name in the attachment header', async () => {
    const res = await fetch(
      `${url}/download/${WORKSPACE_ID}/${encodeURIComponent('Ünï "deck".apkg')}`
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('named-deck');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="_n_ _deck_.apkg"; filename*=UTF-8''%C3%9Cn%C3%AF%20%22deck%22.apkg`
    );
  });

  it.each([
    ['a name with a NUL byte', '%00.apkg'],
    ['a name longer than the filesystem allows', `${'a'.repeat(300)}.apkg`],
  ])('answers 404, not 500, to %s', async (_label, filename) => {
    const res = await fetch(`${url}/download/${WORKSPACE_ID}/${filename}`);

    expect(res.status).toBe(404);
  });
});
