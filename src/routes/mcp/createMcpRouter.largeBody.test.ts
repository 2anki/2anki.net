import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';

import { createMcpRouter } from './createMcpRouter';
import {
  DEFAULT_JSON_BODY_LIMIT_BYTES,
  defaultJsonBody,
} from '../middleware/jsonBodyLimits';

const RESOURCE = 'https://2anki.net/mcp';
const TWO_MB_PHOTO = 'A'.repeat(2 * 1024 * 1024);

const photoToolCall = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name: 'photo_to_deck', arguments: { image: TWO_MB_PHOTO } },
});

function fakeProvider(): OAuthServerProvider {
  return {
    clientsStore: { getClient: async () => undefined },
    authorize: async () => {},
    challengeForAuthorizationCode: async () => 'chal',
    exchangeAuthorizationCode: async () => ({
      access_token: 'a',
      token_type: 'bearer',
    }),
    exchangeRefreshToken: async () => ({
      access_token: 'a',
      token_type: 'bearer',
    }),
    verifyAccessToken: async (token: string): Promise<AuthInfo> => {
      if (token !== 'good') {
        throw new Error('bad token');
      }
      return {
        token,
        clientId: 'client-1',
        scopes: ['mcp'],
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        resource: new URL(RESOURCE),
        extra: { owner: '1' },
      };
    },
  };
}

describe('MCP router behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;
  const seenImageLengths: number[] = [];

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(
      createMcpRouter({
        provider: fakeProvider(),
        issuerUrl: new URL('https://2anki.net'),
        resourceUrl: new URL(RESOURCE),
        onAuthenticatedPost: (req, res) => {
          seenImageLengths.push(req.body.params.arguments.image.length);
          res.json({ ok: true });
        },
        consentSecret: 'test-secret',
        logClientError: () => {},
      })
    );
    app.post('/api/after-mcp', (_req, res) => {
      res.json({ ok: true });
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    seenImageLengths.length = 0;
  });

  const post = (path: string, redirect: RequestRedirect = 'manual') =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      redirect,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer good',
      },
      body: photoToolCall,
    });

  it('sends a 2 MB photo tool call to /mcp through to the handler, parsed', async () => {
    const res = await post('/mcp');
    expect(res.status).toBe(200);
    expect(seenImageLengths).toEqual([TWO_MB_PHOTO.length]);
  });

  it.each(['/', '/mc', '/mcp.', '/?client=claude'])(
    'redirects a 2 MB photo tool call sent to %s with a 308 instead of a 413',
    async (path) => {
      const res = await post(path);
      expect(res.status).toBe(308);
      expect(res.headers.get('location')).toMatch(/^\/mcp(\?|$)/);
    }
  );

  it('delivers a 2 MB photo tool call sent to the bare site address once the client follows the redirect', async () => {
    const res = await post('/', 'follow');
    expect(res.status).toBe(200);
    expect(seenImageLengths).toEqual([TWO_MB_PHOTO.length]);
  });

  it.each(['/api/after-mcp', '/mcp/register', '/mcp/token', '/mcx'])(
    'still refuses a JSON body over the app-wide limit at %s',
    async (path) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          padding: 'x'.repeat(DEFAULT_JSON_BODY_LIMIT_BYTES),
        }),
      });
      expect(res.status).toBe(413);
    }
  );
});
