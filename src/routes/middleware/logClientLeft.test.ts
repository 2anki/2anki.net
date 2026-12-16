import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { CLIENT_LEFT_LOG, logClientLeft } from './logClientLeft';

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.get('/streaming', logClientLeft, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/pdf' });
    res.write('%PDF-partial');
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('gave up waiting for the log');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('logClientLeft', () => {
  it('records the response phase when the client leaves mid-download', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const controller = new AbortController();

    const res = await fetch(`${baseUrl}/streaming`, {
      signal: controller.signal,
    });
    controller.abort();
    await until(() => warn.mock.calls.length > 0);

    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      CLIENT_LEFT_LOG,
      expect.objectContaining({
        route: '/streaming',
        phase: 'response',
        declaredBytes: null,
      })
    );
  });
});
