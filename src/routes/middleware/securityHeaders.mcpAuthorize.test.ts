import cookieParser from 'cookie-parser';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';

import { securityHeaders } from './securityHeaders';
import { createMcpRouter } from '../mcp/createMcpRouter';
import { KnexOAuthProvider } from '../../services/mcp/oauth/KnexOAuthProvider';
import type { McpOAuthDeps } from '../../services/mcp/oauth/KnexOAuthProvider';
import type { StoredMcpClient } from '../../data_layer/McpOAuthClientRepository';
import {
  MCP_AUTHORIZE_PATH,
  MCP_LOGIN_RETURN_COOKIE,
} from '../../lib/mcp/loginReturn';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
const OPENER_POLICY = 'same-origin-allow-popups';

const REGISTERED_CLIENT: StoredMcpClient = {
  client_id: 'client-1',
  client_name: 'Claude',
  redirect_uris: [REDIRECT_URI],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  scope: 'mcp',
  token_endpoint_auth_method: 'none',
  metadata: {},
  client_id_issued_at: 1,
};

function oauthProvider(): KnexOAuthProvider {
  const clientRepo = {
    findById: async (clientId: string) =>
      clientId === REGISTERED_CLIENT.client_id ? REGISTERED_CLIENT : null,
  };
  const authService = { getUserFrom: async () => null };
  return new KnexOAuthProvider({
    clientRepo,
    codeRepo: {},
    tokenRepo: {},
    authService,
    usersRepo: {},
    config: {
      resourceUrl: new URL(RESOURCE),
      loginPath: '/login',
      authorizePath: MCP_AUTHORIZE_PATH,
      consentSecret: 'test-consent-secret',
    },
  } as unknown as McpOAuthDeps);
}

async function withServer(run: (base: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(cookieParser());
  app.use(securityHeaders);
  app.use(
    createMcpRouter({
      provider: oauthProvider(),
      issuerUrl: new URL('https://2anki.net'),
      resourceUrl: new URL(RESOURCE),
      onAuthenticatedPost: (_req, res) => {
        res.json({ ok: true });
      },
      consentSecret: 'test-consent-secret',
      logClientError: () => {},
    })
  );
  app.get('/login', (_req, res) => res.send('<html>spa</html>'));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const authorizeQuery = new URLSearchParams({
  client_id: REGISTERED_CLIENT.client_id,
  redirect_uri: REDIRECT_URI,
  response_type: 'code',
  code_challenge: 'challenge',
  code_challenge_method: 'S256',
  state: 'state-1',
}).toString();

describe('COOP on the real MCP authorize redirect', () => {
  it('sends a signed-out connector to /login with no COOP and a return cookie, and keeps COOP off /login while it is pending', async () => {
    await withServer(async (base) => {
      const authorize = await fetch(
        `${base}${MCP_AUTHORIZE_PATH}?${authorizeQuery}`,
        { redirect: 'manual' }
      );

      expect(authorize.status).toBe(302);
      const location = new URL(authorize.headers.get('location') ?? '', base);
      expect(location.pathname).toBe('/login');
      expect(location.searchParams.get('redirect')).toBe(
        `${MCP_AUTHORIZE_PATH}?${authorizeQuery}`
      );
      expect(authorize.headers.get('cross-origin-opener-policy')).toBeNull();

      const returnCookie = authorize.headers
        .getSetCookie()
        .find((line) => line.startsWith(`${MCP_LOGIN_RETURN_COOKIE}=`));
      expect(returnCookie).toBeDefined();

      const login = await fetch(`${base}/login`, {
        headers: { cookie: (returnCookie ?? '').split(';')[0] },
      });
      expect(login.status).toBe(200);
      expect(login.headers.get('cross-origin-opener-policy')).toBeNull();
    });
  });

  it('sends COOP on /login when no connector return is pending', async () => {
    await withServer(async (base) => {
      const login = await fetch(`${base}/login`);
      expect(login.headers.get('cross-origin-opener-policy')).toBe(
        OPENER_POLICY
      );
    });
  });
});
