import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  SANDBOXED_MEDIA_CSP,
  setSandboxedMediaHeaders,
} from './sandboxedMediaHeaders';

describe('setSandboxedMediaHeaders', () => {
  it('replaces an earlier Content-Security-Policy with the sandboxing one', async () => {
    const app = express();
    app.get('/media', (_req, res) => {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
      setSandboxedMediaHeaders(res);
      res.send('ok');
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/media`);
      expect(res.headers.get('content-security-policy')).toBe(
        SANDBOXED_MEDIA_CSP
      );
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
