import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const sync = vi.hoisted(() => vi.fn());

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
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

async function requestStatus(method: 'POST' | 'HEAD'): Promise<Response> {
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

describe('AnkifyRouter AnkiWeb status probe behind the real access check', () => {
  beforeEach(() => {
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
    sync.mockReset().mockResolvedValue(null);
  });

  it('refuses a POST without a session cookie, as a form from another site arrives under SameSite=Lax', async () => {
    const response = await requestStatus('POST');

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      message: 'Authentication required',
    });
    expect(sync).not.toHaveBeenCalled();
  });

  it('does not route a HEAD to the sync handler', async () => {
    const response = await requestStatus('HEAD');

    expect(response.status).toBe(404);
    expect(sync).not.toHaveBeenCalled();
  });
});
