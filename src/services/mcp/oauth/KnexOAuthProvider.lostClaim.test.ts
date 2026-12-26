import Knex from 'knex';
import { vi } from 'vitest';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

import KnexConfig from '../../../KnexConfig';
import UsersRepository from '../../../data_layer/UsersRepository';
import { McpTokenRepository } from '../../../data_layer/McpTokenRepository';
import {
  McpAuthorizationCodeRepository,
  StoredAuthorizationCode,
} from '../../../data_layer/McpAuthorizationCodeRepository';
import { McpOAuthClientRepository } from '../../../data_layer/McpOAuthClientRepository';
import type AuthenticationService from '../../AuthenticationService';
import { KnexOAuthProvider } from './KnexOAuthProvider';
import { hashSecret } from './tokens';

vi.mock('../../events/track', () => ({ track: vi.fn() }));

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const RESOURCE = 'https://2anki.net/mcp';
const REDIRECT_URI = 'https://claude.ai/callback';
const NOW = new Date('2030-01-01T12:00:00.000Z');
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';

class CodeRepoPausedAfterLookup extends McpAuthorizationCodeRepository {
  constructor(
    database: Knex.Knex,
    private readonly afterLookup: () => Promise<void>
  ) {
    super(database);
  }

  async findByHash(codeHash: string): Promise<StoredAuthorizationCode | null> {
    const row = await super.findByHash(codeHash);
    await this.afterLookup();
    return row;
  }
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'KnexOAuthProvider code exchange that loses the claim (integration)',
  () => {
    const db = Knex(KnexConfig);
    const usersRepo = new UsersRepository(db);
    const runTag = `${process.pid}-${Date.now()}`;
    let userId: number;
    let client: OAuthClientInformationFull;

    function providerWith(codeRepo: McpAuthorizationCodeRepository) {
      return new KnexOAuthProvider({
        clientRepo: new McpOAuthClientRepository(db),
        codeRepo,
        tokenRepo: new McpTokenRepository(db),
        authService: {} as AuthenticationService,
        usersRepo,
        config: {
          resourceUrl: new URL(RESOURCE),
          loginPath: '/login',
          authorizePath: '/mcp/authorize',
          consentSecret: 'test-consent-secret',
        },
        now: () => NOW,
      });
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
          name: 'mcp-lost-claim-test',
          email: `mcp-lost-claim-${runTag}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      const clientId = `lost-claim-${runTag}`.slice(0, 64);
      await new McpOAuthClientRepository(db).create({
        client_id: clientId,
        client_name: 'Lost claim test',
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
      await db('mcp_authorization_codes').insert({
        code_hash: hashSecret('contested-code'),
        client_id: clientId,
        user_id: userId,
        redirect_uri: REDIRECT_URI,
        code_challenge: 'challenge',
        scopes: JSON.stringify(['mcp']),
        resource: RESOURCE,
        expires_at: LATER,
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

    it('an exchange that loses the claim to a completed exchange revokes the pair the winner received', async () => {
      const winner = providerWith(new McpAuthorizationCodeRepository(db));
      let winnerAccessToken = '';
      const loser = providerWith(
        new CodeRepoPausedAfterLookup(db, async () => {
          const tokens = await winner.exchangeAuthorizationCode(
            client,
            'contested-code',
            undefined,
            REDIRECT_URI
          );
          winnerAccessToken = tokens.access_token;
        })
      );

      await expect(
        loser.exchangeAuthorizationCode(
          client,
          'contested-code',
          undefined,
          REDIRECT_URI
        )
      ).rejects.toBeInstanceOf(InvalidGrantError);

      expect(winnerAccessToken).not.toBe('');
      expect(await liveTokenCount()).toBe(0);
      await expect(
        winner.verifyAccessToken(winnerAccessToken)
      ).rejects.toThrow();
    });
  }
);
