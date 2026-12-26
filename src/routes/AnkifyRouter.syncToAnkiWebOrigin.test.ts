import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const ping = vi.hoisted(() => vi.fn());
const sync = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAnkifyAccess', () => ({
  __esModule: true,
  default: (
    _req: unknown,
    res: { locals: Record<string, unknown> },
    next: () => void
  ) => {
    res.locals.owner = 7;
    next();
  },
}));

vi.mock('../data_layer/ankify/AnkifyClientsRepository', () => ({
  AnkifyClientsRepository: vi.fn().mockImplementation(function () {
    return {
      findActiveByOwner: vi.fn().mockResolvedValue({
        id: 1,
        owner: 7,
        anki_port: 8765,
        anki_connect_api_key: null,
      }),
    };
  }),
}));

vi.mock('../services/ankify/buildAnkiConnectClient', () => {
  const ankiConnectStub = () => ({ ping, sync });
  return {
    ankiConnectFactory: ankiConnectStub,
    ankiConnectSendFactory: ankiConnectStub,
  };
});

import AnkifyRouter from './AnkifyRouter';

const SYNC_PATH = '/api/ankify/sync-to-ankiweb';

async function postSync(headers: Record<string, string>, body: string) {
  const app = express();
  app.use(express.json());
  app.use(AnkifyRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fetch(`http://127.0.0.1:${port}${SYNC_PATH}`, {
      method: 'POST',
      headers,
      body,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('AnkifyRouter sync to AnkiWeb origin check', () => {
  beforeEach(() => {
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
    ping.mockReset().mockResolvedValue('pong');
    sync.mockReset().mockResolvedValue(null);
  });

  it.each([
    [
      'a form post',
      { 'content-type': 'application/x-www-form-urlencoded' },
      'a=1',
    ],
    ['a text/plain post', { 'content-type': 'text/plain' }, '{}'],
    [
      'a multipart post',
      { 'content-type': 'multipart/form-data; boundary=x' },
      '--x--',
    ],
    [
      'a JSON post the browser marks same-site, from a sibling subdomain',
      { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' },
      '{}',
    ],
    [
      'a JSON post the browser marks cross-site',
      { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      '{}',
    ],
  ])('refuses %s without running a sync', async (_label, headers, body) => {
    const response = await postSync(headers, body);

    expect(response.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it('syncs once for a JSON post the browser marks same-origin, as the Ankify page sends', async () => {
    const response = await postSync(
      { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      '{}'
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('syncs once for a JSON post with a charset and no Sec-Fetch-Site, as an older browser or a native client sends', async () => {
    const response = await postSync(
      { 'content-type': 'application/json; charset=utf-8' },
      '{}'
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
