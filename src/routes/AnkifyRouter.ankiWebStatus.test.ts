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

async function requestStatus(method: 'GET' | 'POST'): Promise<Response> {
  const app = express();
  app.use(express.json());
  app.use(AnkifyRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fetch(`http://127.0.0.1:${port}${STATUS_PATH}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('AnkifyRouter AnkiWeb status probe', () => {
  beforeEach(() => {
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
    sync.mockReset().mockResolvedValue(null);
  });

  it('does not run an AnkiWeb sync for a GET, which a link from another site can send', async () => {
    const response = await requestStatus('GET');

    expect(response.status).toBe(404);
    expect(sync).not.toHaveBeenCalled();
  });

  it('syncs once and reports linked for a POST from the Ankify page', async () => {
    const response = await requestStatus('POST');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'linked' });
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
