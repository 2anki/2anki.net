import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import Knex from 'knex';
import { vi } from 'vitest';

import KnexConfig from '../../KnexConfig';
import UsersRepository from '../../data_layer/UsersRepository';
import { McpOAuthClientRepository } from '../../data_layer/McpOAuthClientRepository';
import { McpAuthorizationCodeRepository } from '../../data_layer/McpAuthorizationCodeRepository';
import { McpTokenRepository } from '../../data_layer/McpTokenRepository';
import type AuthenticationService from '../../services/AuthenticationService';
import { KnexOAuthProvider } from '../../services/mcp/oauth/KnexOAuthProvider';
import { defaultJsonBody } from '../middleware/jsonBodyLimits';
import { createMcpRouter } from './createMcpRouter';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const ISSUER = 'https://2anki.net';
const RESOURCE = 'https://2anki.net/mcp';
const CONSENT_SECRET = 'registration-payloads-test-secret';

const LONG_REDIRECT_PREFIX = 'https://claude.ai/api/mcp/auth_callback?state=';
const REDIRECT_AT_CAP = `${LONG_REDIRECT_PREFIX}${'s'.repeat(
  2048 - LONG_REDIRECT_PREFIX.length
)}`;

const realClientBodies = (
  runTag: string
): [string, Record<string, unknown>][] => [
  [
    'a ChatGPT-style connector',
    {
      client_name: `ChatGPT-${runTag}`,
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
      logo_uri: 'https://chatgpt.com/favicon.ico',
      client_uri: 'https://chatgpt.com',
    },
  ],
  [
    'Claude Desktop',
    {
      client_name: `Claude Desktop-${runTag}`,
      redirect_uris: [
        'http://127.0.0.1:33418/callback',
        'https://claude.ai/api/mcp/auth_callback',
      ],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    },
  ],
  [
    'a client near the 16 KiB cap with a 2048-character redirect URI',
    {
      client_name: `near-cap-${runTag}`,
      redirect_uris: [REDIRECT_AT_CAP],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      contacts: Array.from(
        { length: 515 },
        (_, i) => `contact-${String(i).padStart(3, '0')}@example.com`
      ),
    },
  ],
];

(RUN_INTEGRATION ? describe : describe.skip)(
  'MCP client registration payloads from real clients (integration)',
  () => {
    const db = Knex(KnexConfig);
    const runTag = `${process.pid}-${Date.now()}`;
    let server: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
      const authService = {
        getUserFrom: async () => null,
      } as unknown as AuthenticationService;

      const provider = new KnexOAuthProvider({
        clientRepo: new McpOAuthClientRepository(db),
        codeRepo: new McpAuthorizationCodeRepository(db),
        tokenRepo: new McpTokenRepository(db),
        authService,
        usersRepo: new UsersRepository(db),
        config: {
          resourceUrl: new URL(RESOURCE),
          loginPath: '/login',
          authorizePath: '/mcp/authorize',
          consentSecret: CONSENT_SECRET,
        },
      });

      const app = express();
      app.use(defaultJsonBody());
      app.use(cookieParser());
      app.use(
        createMcpRouter({
          provider,
          issuerUrl: new URL(ISSUER),
          resourceUrl: new URL(RESOURCE),
          onAuthenticatedPost: (_req, res) => {
            res.json({ ok: true });
          },
          consentSecret: CONSENT_SECRET,
          logClientError: () => {},
        })
      );
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.destroy();
    });

    it.each(realClientBodies(runTag))('registers %s', async (_label, body) => {
      const res = await fetch(`${baseUrl}/mcp/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(201);
      const registered = (await res.json()) as { client_id: string };
      expect(registered.client_id).toEqual(expect.any(String));

      const [row] = await db('mcp_oauth_clients')
        .where({ client_name: body.client_name as string })
        .count<{ count: string }[]>('client_id as count');
      expect(Number(row.count)).toBe(1);
    });

    it('sizes the near-cap body between 15 KiB and 16 KiB', () => {
      const [, , [, nearCap]] = realClientBodies(runTag);
      const bytes = Buffer.byteLength(JSON.stringify(nearCap));
      expect(bytes).toBeGreaterThan(15 * 1024);
      expect(bytes).toBeLessThan(16 * 1024);
    });
  }
);
