import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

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
  const ankiConnectStub = () => ({ sync });
  return {
    ankiConnectFactory: ankiConnectStub,
    ankiConnectSendFactory: ankiConnectStub,
  };
});

import AnkifyRouter from './AnkifyRouter';

const STATUS_PATH = '/api/ankify/clients/active/anki-web-status';

async function postStatus(headers: Record<string, string>, body: string) {
  const app = express();
  app.use(express.json());
  app.use(AnkifyRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fetch(`http://127.0.0.1:${port}${STATUS_PATH}`, {
      method: 'POST',
      headers,
      body,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('AnkifyRouter AnkiWeb status probe origin check edges', () => {
  beforeEach(() => {
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
    sync.mockReset().mockResolvedValue(null);
  });

  it.each([
    [
      'a multipart post',
      { 'content-type': 'multipart/form-data; boundary=x' },
      '--x--',
    ],
    [
      'a JSON post the browser marks cross-site',
      { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
      '{}',
    ],
  ])('refuses %s without running a sync', async (_label, headers, body) => {
    const response = await postStatus(headers, body);

    expect(response.status).toBe(403);
    expect(sync).not.toHaveBeenCalled();
  });

  it('syncs once for a JSON post with a charset and no Sec-Fetch-Site', async () => {
    const response = await postStatus(
      { 'content-type': 'application/json; charset=utf-8' },
      '{}'
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'linked' });
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
