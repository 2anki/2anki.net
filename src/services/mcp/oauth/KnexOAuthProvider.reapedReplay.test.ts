import { randomUUID } from 'crypto';
import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';

import KnexConfig from '../../../KnexConfig';
import UsersRepository from '../../../data_layer/UsersRepository';
import { McpTokenRepository } from '../../../data_layer/McpTokenRepository';
import { McpAuthorizationCodeRepository } from '../../../data_layer/McpAuthorizationCodeRepository';
import { McpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import { reapMcpOAuth } from '../../../lib/mcp/jobs/scheduleMcpOAuthReaper';
import type AuthenticationService from '../../AuthenticationService';
import { KnexOAuthProvider } from './KnexOAuthProvider';
import { hashSecret } from './tokens';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
// The clean-up runs on the whole database, which other suites share in CI. A
// 2001 clock keeps it away from their rows.
const ISSUED_AT = new Date('2001-01-01T12:00:00.000Z');
const CODE_EXPIRES_AT = new Date('2001-01-01T12:10:00.000Z');
const AFTER_CODE_EXPIRY = new Date('2001-01-01T13:00:00.000Z');
const AFTER_REFRESH_EXPIRY = new Date('2001-03-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';

(RUN_INTEGRATION ? describe : describe.skip)(
  'KnexOAuthProvider code replay after the hourly clean-up (integration)',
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

    const reap = (now: Date) =>
      reapMcpOAuth(
        {
          authorizationCodes: new McpAuthorizationCodeRepository(db),
          tokens: new McpTokenRepository(db),
          clients: new McpOAuthClientRepository(db),
        },
        now
      );

    const exchange = () =>
      provider.exchangeAuthorizationCode(
        client,
        'reaped-code',
        undefined,
        REDIRECT_URI
      );

    async function codeIsStored(): Promise<boolean> {
      const row = await db('mcp_authorization_codes')
        .where({ code_hash: hashSecret('reaped-code') })
        .first('id');
      return row != null;
    }

    async function clientIsStored(): Promise<boolean> {
      const row = await db('mcp_oauth_clients')
        .where({ client_id: client.client_id })
        .first('client_id');
      return row != null;
    }

    beforeEach(async () => {
      clock = ISSUED_AT;
      const [row] = await db('users')
        .insert({
          name: 'mcp-reaped-replay-test',
          email: `mcp-reaped-replay-${runTag}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      const clientId = `reaped-replay-${runTag}`.slice(0, 64);
      await new McpOAuthClientRepository(db).create({
        client_id: clientId,
        client_name: 'Reaped replay test',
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
        code_hash: hashSecret('reaped-code'),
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

    it('a replay after the hourly clean-up still revokes the pair it issued', async () => {
      await exchange();
      clock = AFTER_CODE_EXPIRY;
      await reap(clock);

      await expect(exchange()).rejects.toThrow(/already used/);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a replay after the first pair was rotated and cleaned up revokes the rotated pair', async () => {
      const issued = await exchange();
      clock = new Date('2001-01-25T12:00:00.000Z');
      await provider.exchangeRefreshToken(client, issued.refresh_token ?? '');
      clock = new Date('2001-02-05T12:00:00.000Z');
      await reap(clock);

      await expect(exchange()).rejects.toThrow(/already used/);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a replay still revokes the access token of a client that revoked only its refresh token', async () => {
      const issued = await exchange();
      clock = new Date('2001-01-01T12:30:00.000Z');
      await provider.revokeToken(client, { token: issued.refresh_token ?? '' });
      expect(await liveTokenCount()).toBe(1);
      await reap(clock);

      await expect(exchange()).rejects.toThrow(/already used/);
      expect(await liveTokenCount()).toBe(0);
    });

    it('the clean-up keeps a code and its client for a minute after the refresh token expires, then deletes both', async () => {
      await exchange();
      const refresh = await db('mcp_refresh_tokens')
        .where({ user_id: userId })
        .first('expires_at');

      const refreshExpiry = refresh.expires_at.getTime();

      await reap(new Date(refreshExpiry + 30 * 1000));
      expect(await codeIsStored()).toBe(true);
      expect(await clientIsStored()).toBe(true);

      await reap(new Date(refreshExpiry + 2 * 60 * 1000));
      expect(await codeIsStored()).toBe(false);
      expect(await clientIsStored()).toBe(false);
    });

    it.each([
      ['a random family', randomUUID()],
      ['no family', null],
    ])(
      'the clean-up deletes a consumed code no token derives from and leaves tokens with %s alone',
      async (_label, familyId) => {
        await db('mcp_authorization_codes')
          .where({ code_hash: hashSecret('reaped-code') })
          .update({ consumed_at: ISSUED_AT });
        for (const table of ['mcp_access_tokens', 'mcp_refresh_tokens']) {
          await db(table).insert({
            token_hash: hashSecret(`${table}-${runTag}`),
            client_id: client.client_id,
            user_id: userId,
            scopes: JSON.stringify(['mcp']),
            resource: RESOURCE,
            expires_at: AFTER_REFRESH_EXPIRY,
            family_id: familyId,
          });
        }

        await reap(AFTER_CODE_EXPIRY);

        expect(await codeIsStored()).toBe(false);
        expect(await liveTokenCount()).toBe(2);
      }
    );

    it('the clean-up deletes an expired code that was never redeemed', async () => {
      await reap(AFTER_CODE_EXPIRY);

      expect(await codeIsStored()).toBe(false);
    });

    it('the clean-up keeps a redeemed code while its refresh token lives and deletes it afterwards', async () => {
      await exchange();

      await reap(AFTER_CODE_EXPIRY);
      expect(await codeIsStored()).toBe(true);

      await reap(AFTER_REFRESH_EXPIRY);
      expect(await codeIsStored()).toBe(false);
    });

    it('the clean-up deletes a redeemed code once its tokens are revoked', async () => {
      await exchange();
      await new McpTokenRepository(db).revokeAllForUserClient(
        userId,
        client.client_id
      );

      await reap(AFTER_CODE_EXPIRY);

      expect(await codeIsStored()).toBe(false);
    });
  }
);
