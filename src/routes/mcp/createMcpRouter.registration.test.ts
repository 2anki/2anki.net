import crypto from 'node:crypto';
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
import { computeConsentToken } from '../../services/mcp/oauth/consent';
import { defaultJsonBody } from '../middleware/jsonBodyLimits';
import { createMcpRouter } from './createMcpRouter';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const ISSUER = 'https://2anki.net';
const RESOURCE = 'https://2anki.net/mcp';
const CONSENT_SECRET = 'registration-test-secret';
const SESSION = 'registration-test-session';
const SAMPLE_HASH = 'hashed-pw';

const CLAUDE_AI_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CLAUDE_CODE_REDIRECT = 'http://localhost:53682/callback';

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
  return { verifier, challenge };
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'MCP client registration through the router (integration)',
  () => {
    const db = Knex(KnexConfig);
    const runTag = `${process.pid}-${Date.now()}`;
    let server: http.Server;
    let baseUrl: string;
    let userId: number;

    beforeAll(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-registration-test',
          email: `mcp-registration-${runTag}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;

      const authService = {
        getUserFrom: async (token: string) =>
          token === SESSION ? { id: userId } : null,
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

    const register = (body: Record<string, unknown>) =>
      fetch(`${baseUrl}/mcp/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const storedClientCount = async (clientName: string): Promise<number> => {
      const [row] = await db('mcp_oauth_clients')
        .where({ client_name: clientName })
        .count<{ count: string }[]>('client_id as count');
      return Number(row.count);
    };

    const postForm = (path: string, form: Record<string, string>) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: `token=${SESSION}`,
        },
        body: new URLSearchParams(form).toString(),
      });

    it.each([
      ['the Claude.ai connector', 'Claude', CLAUDE_AI_REDIRECT],
      ['the Claude Code plugin', 'Claude Code (2anki)', CLAUDE_CODE_REDIRECT],
    ])(
      'registers %s and connects it end to end',
      async (_label, clientName, redirectUri) => {
        const registered = await register({
          client_name: clientName,
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        });
        expect(registered.status).toBe(201);
        const { client_id: clientId } = (await registered.json()) as {
          client_id: string;
        };

        const { verifier, challenge } = pkcePair();
        const state = 'st+ate/with=odd&chars';
        const authorizeFields = {
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'mcp',
          state,
          resource: RESOURCE,
        };

        const consent = await fetch(
          `${baseUrl}/mcp/authorize?${new URLSearchParams(authorizeFields)}`,
          { headers: { cookie: `token=${SESSION}` }, redirect: 'manual' }
        );
        expect(consent.status).toBe(200);
        expect(consent.headers.get('content-type')).toMatch(/text\/html/);

        const approved = await postForm('/mcp/authorize', {
          ...authorizeFields,
          consent: 'approve',
          csrf: computeConsentToken(SESSION, CONSENT_SECRET),
        });
        expect(approved.status).toBe(302);
        const location = new URL(approved.headers.get('location') ?? '');
        expect(`${location.origin}${location.pathname}`).toBe(redirectUri);
        expect(location.searchParams.get('state')).toBe(state);
        expect(location.searchParams.get('iss')).toBe(`${ISSUER}/`);
        const code = location.searchParams.get('code') ?? '';

        const tokens = await postForm('/mcp/token', {
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: verifier,
          redirect_uri: redirectUri,
          resource: RESOURCE,
        });
        expect(tokens.status).toBe(200);
        const issued = (await tokens.json()) as {
          access_token: string;
          refresh_token: string;
        };
        expect(issued.access_token).toMatch(/^mcp_at_/);

        const mcpCall = await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${issued.access_token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
        });
        expect(mcpCall.status).toBe(200);

        const refreshed = await postForm('/mcp/token', {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: issued.refresh_token,
        });
        expect(refreshed.status).toBe(200);
        const rotated = (await refreshed.json()) as { refresh_token: string };
        expect(rotated.refresh_token).not.toBe(issued.refresh_token);
      }
    );

    it('refuses a redirect URI longer than 2048 characters and stores nothing', async () => {
      const clientName = `long-redirect-${runTag}`;
      const res = await register({
        client_name: clientName,
        redirect_uris: [`https://claude.ai/${'a'.repeat(2048)}`],
        token_endpoint_auth_method: 'none',
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_request' });
      expect(await storedClientCount(clientName)).toBe(0);
    });

    it('refuses client metadata over 16 KiB and stores nothing', async () => {
      const clientName = `bulky-metadata-${runTag}`;
      const res = await register({
        client_name: clientName,
        redirect_uris: [CLAUDE_AI_REDIRECT],
        token_endpoint_auth_method: 'none',
        contacts: Array.from(
          { length: 400 },
          (_, i) => `contact-${i}@example.com`
        ),
        software_statement: 'x'.repeat(8 * 1024),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: 'invalid_client_metadata',
      });
      expect(await storedClientCount(clientName)).toBe(0);
    });
  }
);
