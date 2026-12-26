import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';

import KnexConfig from '../../KnexConfig';
import UsersRepository from '../../data_layer/UsersRepository';
import { McpOAuthClientRepository } from '../../data_layer/McpOAuthClientRepository';
import { McpAuthorizationCodeRepository } from '../../data_layer/McpAuthorizationCodeRepository';
import { McpTokenRepository } from '../../data_layer/McpTokenRepository';
import type AuthenticationService from '../../services/AuthenticationService';
import { KnexOAuthProvider } from '../../services/mcp/oauth/KnexOAuthProvider';
import { ClientMetadataDocumentResolver } from '../../services/mcp/oauth/clientMetadataDocument';
import { computeConsentToken } from '../../services/mcp/oauth/consent';
import { hashSecret } from '../../services/mcp/oauth/tokens';
import { defaultJsonBody } from '../middleware/jsonBodyLimits';
import { createMcpRouter } from './createMcpRouter';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const ISSUER = 'https://2anki.net';
const RESOURCE = 'https://2anki.net/mcp';
const CONSENT_SECRET = 'code-replay-test-secret';
const SAMPLE_HASH = 'hashed-pw';

const CLAUDE_AI_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CLAUDE_CODE_REDIRECT = 'http://localhost:53682/callback';
const METADATA_DOCUMENT_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client';

class FixedMetadataDocument extends ClientMetadataDocumentResolver {
  async resolve(clientId: string): Promise<OAuthClientInformationFull> {
    return {
      client_id: clientId,
      client_name: 'Claude',
      redirect_uris: [CLAUDE_AI_REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
}

interface Connection {
  code: string;
  verifier: string;
  access_token: string;
  refresh_token: string;
}

function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');
  return { verifier, challenge };
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'MCP authorization code replay through the router (integration)',
  () => {
    const db = Knex(KnexConfig);
    const runTag = `${process.pid}-${Date.now()}`;
    const userIds: number[] = [];
    const clientIds: string[] = [];
    let server: http.Server;
    let baseUrl: string;

    beforeAll(async () => {
      const authService = {
        getUserFrom: async (token: string) => {
          const match = /^session-(\d+)$/.exec(token);
          return match == null ? null : { id: Number(match[1]) };
        },
      } as unknown as AuthenticationService;

      const provider = new KnexOAuthProvider({
        clientRepo: new McpOAuthClientRepository(db),
        codeRepo: new McpAuthorizationCodeRepository(db),
        tokenRepo: new McpTokenRepository(db),
        authService,
        usersRepo: new UsersRepository(db),
        clientMetadataResolver: new FixedMetadataDocument(),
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
      for (const table of [
        'mcp_access_tokens',
        'mcp_refresh_tokens',
        'mcp_authorization_codes',
      ]) {
        await db(table).whereIn('user_id', userIds).del();
      }
      await db('users').whereIn('id', userIds).del();
      await db('mcp_oauth_clients').whereIn('client_id', clientIds).del();
      await db.destroy();
    });

    const createUser = async (): Promise<number> => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-code-replay-test',
          email: `mcp-code-replay-${runTag}-${userIds.length}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userIds.push(row.id);
      return row.id;
    };

    const postForm = (
      path: string,
      form: Record<string, string>,
      cookie?: string
    ) =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          ...(cookie == null ? {} : { cookie }),
        },
        body: new URLSearchParams(form).toString(),
      });

    const registerClient = async (redirectUri: string): Promise<string> => {
      const registered = await fetch(`${baseUrl}/mcp/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: `code-replay-${runTag}`,
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
      });
      expect(registered.status).toBe(201);
      const { client_id: clientId } = (await registered.json()) as {
        client_id: string;
      };
      clientIds.push(clientId);
      return clientId;
    };

    const authorizationCode = async (
      userId: number,
      clientId: string,
      redirectUri: string,
      challenge: string
    ): Promise<string> => {
      const approved = await postForm(
        '/mcp/authorize',
        {
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          scope: 'mcp',
          resource: RESOURCE,
          consent: 'approve',
          csrf: computeConsentToken(`session-${userId}`, CONSENT_SECRET),
        },
        `token=session-${userId}`
      );
      expect(approved.status).toBe(302);
      const location = new URL(approved.headers.get('location') ?? '');
      return location.searchParams.get('code') ?? '';
    };

    const exchangeCode = (
      clientId: string,
      redirectUri: string,
      code: string,
      verifier: string
    ) =>
      postForm('/mcp/token', {
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource: RESOURCE,
      });

    const refresh = (clientId: string, refreshToken: string) =>
      postForm('/mcp/token', {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      });

    const mcpCallStatus = async (accessToken: string): Promise<number> => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      return res.status;
    };

    const connect = async (
      userId: number,
      clientId: string,
      redirectUri: string
    ): Promise<Connection> => {
      const { verifier, challenge } = pkcePair();
      const code = await authorizationCode(
        userId,
        clientId,
        redirectUri,
        challenge
      );
      const exchanged = await exchangeCode(
        clientId,
        redirectUri,
        code,
        verifier
      );
      expect(exchanged.status).toBe(200);
      const tokens = (await exchanged.json()) as {
        access_token: string;
        refresh_token: string;
      };
      return { code, verifier, ...tokens };
    };

    const refreshedPair = async (
      clientId: string,
      refreshToken: string
    ): Promise<{ access_token: string; refresh_token: string }> => {
      const res = await refresh(clientId, refreshToken);
      expect(res.status).toBe(200);
      return (await res.json()) as {
        access_token: string;
        refresh_token: string;
      };
    };

    describe.each([
      ['the Claude.ai connector', CLAUDE_AI_REDIRECT],
      ['the Claude Code plugin', CLAUDE_CODE_REDIRECT],
    ])('for %s', (_label, redirectUri) => {
      it('a single use of a code connects, and refresh rotation keeps working', async () => {
        const userId = await createUser();
        const clientId = await registerClient(redirectUri);
        const connection = await connect(userId, clientId, redirectUri);

        expect(await mcpCallStatus(connection.access_token)).toBe(200);
        const rotated = await refreshedPair(clientId, connection.refresh_token);
        expect(rotated.refresh_token).not.toBe(connection.refresh_token);
        expect(await mcpCallStatus(rotated.access_token)).toBe(200);
        expect(
          (await refreshedPair(clientId, rotated.refresh_token)).access_token
        ).toMatch(/^mcp_at_/);
      });

      it('a replayed code is refused and revokes the tokens first issued from it', async () => {
        const userId = await createUser();
        const clientId = await registerClient(redirectUri);
        const connection = await connect(userId, clientId, redirectUri);

        const replay = await exchangeCode(
          clientId,
          redirectUri,
          connection.code,
          connection.verifier
        );
        expect(replay.status).toBe(400);
        expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });

        expect(await mcpCallStatus(connection.access_token)).toBe(401);
        const refreshAfter = await refresh(clientId, connection.refresh_token);
        expect(refreshAfter.status).toBe(400);
        expect(await refreshAfter.json()).toMatchObject({
          error: 'invalid_grant',
        });
      });

      it('a replayed code also revokes the pairs rotated from its tokens', async () => {
        const userId = await createUser();
        const clientId = await registerClient(redirectUri);
        const connection = await connect(userId, clientId, redirectUri);
        const rotated = await refreshedPair(clientId, connection.refresh_token);

        const replay = await exchangeCode(
          clientId,
          redirectUri,
          connection.code,
          connection.verifier
        );
        expect(replay.status).toBe(400);

        expect(await mcpCallStatus(rotated.access_token)).toBe(401);
        expect((await refresh(clientId, rotated.refresh_token)).status).toBe(
          400
        );
      });

      it('a replayed code leaves another connection of the same user and client working', async () => {
        const userId = await createUser();
        const clientId = await registerClient(redirectUri);
        const replayed = await connect(userId, clientId, redirectUri);
        const other = await connect(userId, clientId, redirectUri);

        const replay = await exchangeCode(
          clientId,
          redirectUri,
          replayed.code,
          replayed.verifier
        );
        expect(replay.status).toBe(400);

        expect(await mcpCallStatus(other.access_token)).toBe(200);
        expect(
          (await refreshedPair(clientId, other.refresh_token)).access_token
        ).toMatch(/^mcp_at_/);
      });
    });

    it('a replayed code leaves a token issued before token families working', async () => {
      const userId = await createUser();
      const clientId = await registerClient(CLAUDE_AI_REDIRECT);
      const legacyAccess = `mcp_at_legacy-${runTag}`;
      await db('mcp_access_tokens').insert({
        token_hash: hashSecret(legacyAccess),
        client_id: clientId,
        user_id: userId,
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        family_id: null,
      });
      const connection = await connect(userId, clientId, CLAUDE_AI_REDIRECT);

      const replay = await exchangeCode(
        clientId,
        CLAUDE_AI_REDIRECT,
        connection.code,
        connection.verifier
      );
      expect(replay.status).toBe(400);

      expect(await mcpCallStatus(connection.access_token)).toBe(401);
      expect(await mcpCallStatus(legacyAccess)).toBe(200);
    });

    it('two simultaneous exchanges of one code issue one pair and then revoke it', async () => {
      const userId = await createUser();
      const clientId = METADATA_DOCUMENT_CLIENT_ID;
      const { verifier, challenge } = pkcePair();
      const code = await authorizationCode(
        userId,
        clientId,
        CLAUDE_AI_REDIRECT,
        challenge
      );

      const responses = await Promise.all([
        exchangeCode(clientId, CLAUDE_AI_REDIRECT, code, verifier),
        exchangeCode(clientId, CLAUDE_AI_REDIRECT, code, verifier),
      ]);
      expect(responses.map((res) => res.status).sort()).toEqual([200, 400]);
      const winner = responses.find((res) => res.status === 200);
      const tokens = (await winner?.json()) as {
        access_token: string;
        refresh_token: string;
      };

      expect(await mcpCallStatus(tokens.access_token)).toBe(401);
      expect((await refresh(clientId, tokens.refresh_token)).status).toBe(400);
    });

    it('a replayed code leaves another user holding the same family id alone', async () => {
      const userA = await createUser();
      const userB = await createUser();
      const clientId = METADATA_DOCUMENT_CLIENT_ID;
      const connection = await connect(userA, clientId, CLAUDE_AI_REDIRECT);
      const issuedToA = (await db('mcp_access_tokens')
        .where({ token_hash: hashSecret(connection.access_token) })
        .first('family_id', 'client_id')) as {
        family_id: string;
        client_id: string;
      };
      const otherAccess = `mcp_at_other-user-${runTag}`;
      await db('mcp_access_tokens').insert({
        token_hash: hashSecret(otherAccess),
        client_id: issuedToA.client_id,
        user_id: userB,
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
        family_id: issuedToA.family_id,
      });

      const replay = await exchangeCode(
        clientId,
        CLAUDE_AI_REDIRECT,
        connection.code,
        connection.verifier
      );
      expect(replay.status).toBe(400);

      expect(await mcpCallStatus(connection.access_token)).toBe(401);
      expect(await mcpCallStatus(otherAccess)).toBe(200);
    });

    it('a replayed code with the wrong verifier is refused and revokes nothing', async () => {
      const userId = await createUser();
      const clientId = await registerClient(CLAUDE_AI_REDIRECT);
      const connection = await connect(userId, clientId, CLAUDE_AI_REDIRECT);

      const replay = await exchangeCode(
        clientId,
        CLAUDE_AI_REDIRECT,
        connection.code,
        pkcePair().verifier
      );
      expect(replay.status).toBe(400);

      expect(await mcpCallStatus(connection.access_token)).toBe(200);
      expect(
        (await refreshedPair(clientId, connection.refresh_token)).access_token
      ).toMatch(/^mcp_at_/);
    });

    it('a replayed code from a client metadata document revokes its tokens', async () => {
      const userId = await createUser();
      const connection = await connect(
        userId,
        METADATA_DOCUMENT_CLIENT_ID,
        CLAUDE_AI_REDIRECT
      );
      expect(await mcpCallStatus(connection.access_token)).toBe(200);

      const replay = await exchangeCode(
        METADATA_DOCUMENT_CLIENT_ID,
        CLAUDE_AI_REDIRECT,
        connection.code,
        connection.verifier
      );
      expect(replay.status).toBe(400);

      expect(await mcpCallStatus(connection.access_token)).toBe(401);
      expect(
        (await refresh(METADATA_DOCUMENT_CLIENT_ID, connection.refresh_token))
          .status
      ).toBe(400);
    });
  }
);
