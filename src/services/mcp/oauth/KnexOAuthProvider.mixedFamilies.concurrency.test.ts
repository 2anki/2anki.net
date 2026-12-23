import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidGrantError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';

import KnexConfig from '../../../KnexConfig';
import UsersRepository from '../../../data_layer/UsersRepository';
import { McpTokenRepository } from '../../../data_layer/McpTokenRepository';
import { McpAuthorizationCodeRepository } from '../../../data_layer/McpAuthorizationCodeRepository';
import { McpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import type AuthenticationService from '../../AuthenticationService';
import { KnexOAuthProvider } from './KnexOAuthProvider';
import { REFRESH_TOKEN_REUSE_GRACE_SECONDS, hashSecret } from './tokens';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';
const FAMILY_F = '7a2d4c6e-8f1b-4a3c-9d5e-0b1c2d3e4f5a';

(RUN_INTEGRATION ? describe : describe.skip)(
  'KnexOAuthProvider reuse detection across tokens with and without a family (integration)',
  () => {
    const db = Knex(KnexConfig);
    const usersRepo = new UsersRepository(db);
    let sequence = 0;
    let userId: number;
    let client: OAuthClientInformationFull;

    const unique = (label: string) =>
      `${label}-${process.pid}-${Date.now()}-${sequence++}`;

    function providerAt(now: Date) {
      return new KnexOAuthProvider({
        clientRepo: new McpOAuthClientRepository(db),
        codeRepo: new McpAuthorizationCodeRepository(db),
        tokenRepo: new McpTokenRepository(db),
        authService: {} as AuthenticationService,
        usersRepo,
        config: {
          resourceUrl: new URL(RESOURCE),
          loginPath: '/login',
          authorizePath: '/mcp/authorize',
          consentSecret: 'test-consent-secret',
        },
        now: () => now,
      });
    }

    const afterGrace = () =>
      providerAt(
        new Date(NOW.getTime() + REFRESH_TOKEN_REUSE_GRACE_SECONDS * 1000)
      );

    function tokenRow(token: string, familyId: string | null) {
      return {
        token_hash: hashSecret(token),
        client_id: client.client_id,
        user_id: userId,
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: LATER,
        family_id: familyId,
      };
    }

    async function seedRefreshToken(
      token: string,
      familyId: string | null,
      revokedAt: Date | null = null
    ): Promise<void> {
      await db('mcp_refresh_tokens').insert({
        ...tokenRow(token, familyId),
        revoked_at: revokedAt,
      });
    }

    async function seedAccessToken(
      token: string,
      familyId: string | null
    ): Promise<void> {
      await db('mcp_access_tokens').insert(tokenRow(token, familyId));
    }

    async function connect(code: string) {
      await db('mcp_authorization_codes').insert({
        code_hash: hashSecret(code),
        client_id: client.client_id,
        user_id: userId,
        redirect_uri: REDIRECT_URI,
        code_challenge: 'challenge',
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: LATER,
      });
      return providerAt(NOW).exchangeAuthorizationCode(
        client,
        code,
        undefined,
        REDIRECT_URI
      );
    }

    async function refreshFamily(token: string): Promise<string | null> {
      const row = await db('mcp_refresh_tokens')
        .where({ token_hash: hashSecret(token) })
        .first('family_id');
      return row.family_id;
    }

    async function refreshRevokedAt(token: string): Promise<Date | null> {
      const row = await db('mcp_refresh_tokens')
        .where({ token_hash: hashSecret(token) })
        .first('revoked_at');
      return row.revoked_at;
    }

    async function accessFamily(token: string): Promise<string | null> {
      const row = await db('mcp_access_tokens')
        .where({ token_hash: hashSecret(token) })
        .first('family_id');
      return row.family_id;
    }

    async function liveTokenCount(): Promise<number> {
      const [access] = await db('mcp_access_tokens')
        .where({ user_id: userId })
        .whereNull('revoked_at')
        .count<{ count: string }[]>('id as count');
      const [refresh] = await db('mcp_refresh_tokens')
        .where({ user_id: userId })
        .whereNull('revoked_at')
        .count<{ count: string }[]>('id as count');
      return Number(access.count) + Number(refresh.count);
    }

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-mixed-family-test',
          email: `${unique('mcp-mixed-family')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      const clientId = unique('mixed-client').slice(0, 64);
      await new McpOAuthClientRepository(db).create({
        client_id: clientId,
        client_name: 'Mixed family test',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp',
        token_endpoint_auth_method: 'none',
        metadata: {},
        client_id_issued_at: Math.floor(NOW.getTime() / 1000),
      });
      client = {
        client_id: clientId,
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
      };
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db('users').where({ id: userId }).del();
      await db('mcp_oauth_clients')
        .where({ client_id: client.client_id })
        .del();
    });

    afterAll(() => db.destroy());

    it('a family token replayed after the grace window revokes the familyless successor an older build rotated it into, and leaves another family live', async () => {
      await seedRefreshToken('family-f-ancestor', FAMILY_F, NOW);
      await seedRefreshToken('familyless-successor', null);
      await seedAccessToken('familyless-successor-access', null);
      const otherConnection = await connect('family-g');
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const later = afterGrace();

      await expect(
        later.exchangeRefreshToken(client, 'family-f-ancestor')
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await refreshRevokedAt('familyless-successor')).toBeInstanceOf(
        Date
      );
      await expect(
        later.verifyAccessToken('familyless-successor-access')
      ).rejects.toBeInstanceOf(InvalidTokenError);
      await expect(
        later.verifyAccessToken(otherConnection.access_token)
      ).resolves.toMatchObject({ clientId: client.client_id });
      await expect(
        later.exchangeRefreshToken(client, otherConnection.refresh_token!)
      ).resolves.toMatchObject({ token_type: 'bearer' });
    });

    it('a token with no family keeps no family through a rotation, and its replay after the grace window still revokes every token of that user and client', async () => {
      await seedRefreshToken('issued-before-families', null);
      const rotated = await providerAt(NOW).exchangeRefreshToken(
        client,
        'issued-before-families'
      );
      await connect('family-g');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(await refreshFamily(rotated.refresh_token!)).toBeNull();
      expect(await accessFamily(rotated.access_token)).toBeNull();

      await expect(
        afterGrace().exchangeRefreshToken(client, 'issued-before-families')
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(await liveTokenCount()).toBe(0);
      expect(warn).toHaveBeenCalledWith(
        '[mcp-oauth] revoked refresh token presented again; revoked the grant',
        { grantType: 'refresh_token', revoked: 'user_client' }
      );
    });
  }
);
