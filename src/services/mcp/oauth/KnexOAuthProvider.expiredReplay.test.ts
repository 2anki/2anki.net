import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

import KnexConfig from '../../../KnexConfig';
import UsersRepository from '../../../data_layer/UsersRepository';
import { McpTokenRepository } from '../../../data_layer/McpTokenRepository';
import { McpAuthorizationCodeRepository } from '../../../data_layer/McpAuthorizationCodeRepository';
import { McpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import type AuthenticationService from '../../AuthenticationService';
import { KnexOAuthProvider } from './KnexOAuthProvider';
import { hashSecret } from './tokens';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
const ISSUED_AT = new Date('2030-01-01T12:00:00.000Z');
const CODE_EXPIRES_AT = new Date('2030-01-01T12:10:00.000Z');
const AFTER_CODE_EXPIRY = new Date('2030-01-01T13:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';

(RUN_INTEGRATION ? describe : describe.skip)(
  'KnexOAuthProvider replay of an expired authorization code (integration)',
  () => {
    const db = Knex(KnexConfig);
    const usersRepo = new UsersRepository(db);
    const runTag = `${process.pid}-${Date.now()}`;
    let clock = ISSUED_AT;
    let userId: number;
    let client: OAuthClientInformationFull;

    const provider = new KnexOAuthProvider({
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
      now: () => clock,
    });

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
      clock = ISSUED_AT;
      const [row] = await db('users')
        .insert({
          name: 'mcp-expired-replay-test',
          email: `mcp-expired-replay-${runTag}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      const clientId = `expired-replay-${runTag}`.slice(0, 64);
      await new McpOAuthClientRepository(db).create({
        client_id: clientId,
        client_name: 'Expired replay test',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp',
        token_endpoint_auth_method: 'none',
        metadata: {},
        client_id_issued_at: Math.floor(ISSUED_AT.getTime() / 1000),
      });
      client = {
        client_id: clientId,
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'none',
      };
      await db('mcp_authorization_codes').insert({
        code_hash: hashSecret('expiring-code'),
        client_id: clientId,
        user_id: userId,
        redirect_uri: REDIRECT_URI,
        code_challenge: 'challenge',
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: CODE_EXPIRES_AT,
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await db('users').where({ id: userId }).del();
      await db('mcp_oauth_clients')
        .where({ client_id: client.client_id })
        .del();
    });

    afterAll(() => db.destroy());

    it('a replay of an expired code still revokes the pair it issued', async () => {
      await provider.exchangeAuthorizationCode(
        client,
        'expiring-code',
        undefined,
        REDIRECT_URI
      );
      expect(await liveTokenCount()).toBe(2);

      clock = AFTER_CODE_EXPIRY;
      const replay = provider.exchangeAuthorizationCode(
        client,
        'expiring-code',
        undefined,
        REDIRECT_URI
      );

      await expect(replay).rejects.toBeInstanceOf(InvalidGrantError);
      await expect(replay).rejects.toThrow(/already used/);
      expect(await liveTokenCount()).toBe(0);
    });
  }
);
