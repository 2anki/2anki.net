import { vi, type Mocked } from 'vitest';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn() }));

async function buildServer() {
  const { default: ReEngagementRouter } = await import('./ReEngagementRouter');
  const app = express();
  app.use(express.json());
  app.use(ReEngagementRouter());
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('ReEngagementRouter', () => {
  let server: http.Server;
  let url: string;

  beforeAll(async () => {
    ({ server, url } = await buildServer());
  });

  afterAll(() => server.close());

  describe('GET /feedback/onboarding', () => {
    beforeEach(() => vi.stubEnv('DOMAIN', 'https://2anki.net'));

    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['a token from a delivered email', '/feedback/onboarding?uid=valid'],
      ['an unknown token', '/feedback/onboarding?uid=bad'],
      ['no token', '/feedback/onboarding'],
    ])('sends a click with %s to the uploader', async (_label, path) => {
      const res = await fetch(`${url}${path}`, { redirect: 'manual' });

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://2anki.net/upload');
    });
  });

  describe('POST /feedback/onboarding', () => {
    it('answers a stale survey submit with 404', async () => {
      const res = await fetch(`${url}/feedback/onboarding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stoppedReason: 'Other' }),
      });
      expect(res.status).toBe(404);
    });
  });
});
