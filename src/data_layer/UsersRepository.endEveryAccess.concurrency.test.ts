import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import { McpTokenRepository, NewTokenPair } from './McpTokenRepository';
import UsersRepository from './UsersRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const NOW = new Date('2030-01-01T12:00:00.000Z');
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';
const LOCK_WAIT_POLL_MS = 20;
const LOCK_WAIT_LIMIT_MS = 5000;
const FAMILY = '2b7d4c1e-8a3f-4e6b-9d0c-1f2e3a4b5c6d';

(RUN_INTEGRATION ? describe : describe.skip)(
  'UsersRepository.endEveryAccessOf while a connector token is minted (integration)',
  () => {
    const applicationName = `end-every-access-race-${process.pid}`;
    const db = Knex({
      ...KnexConfig,
      connection: {
        connectionString: process.env.DATABASE_URL,
        application_name: applicationName,
      },
    });
    const tokens = new McpTokenRepository(db);
    const users = new UsersRepository(db);
    let sequence = 0;
    let userId: number;
    let clientId: string;

    const unique = (label: string) =>
      `${label}-${process.pid}-${Date.now()}-${sequence++}`;

    function pairFor(label: string): NewTokenPair {
      const shared = {
        client_id: clientId,
        user_id: userId,
        scopes: ['mcp'],
        resource: 'https://2anki.net/mcp',
        expires_at: LATER,
        family_id: FAMILY,
      };
      return {
        access: { ...shared, token_hash: unique(`${label}-at`) },
        refresh: { ...shared, token_hash: unique(`${label}-rt`) },
      };
    }

    async function waitForLockWaiters(count: number): Promise<void> {
      const deadline = Date.now() + LOCK_WAIT_LIMIT_MS;
      while (Date.now() < deadline) {
        const [row] = await db('pg_stat_activity')
          .where({ application_name: applicationName, wait_event_type: 'Lock' })
          .count<{ count: string }[]>('pid as count');
        if (Number(row.count) >= count) {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_POLL_MS));
      }
      throw new Error(`fewer than ${count} sessions waited on a lock`);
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

    async function mintHeldBehindEndingAccess(
      mint: (pair: NewTokenPair) => Promise<boolean>
    ): Promise<boolean> {
      const pair = pairFor('new');
      const holdsNewAccessHash = await db.transaction();
      await holdsNewAccessHash('mcp_access_tokens').insert({
        ...pair.access,
        scopes: JSON.stringify(pair.access.scopes),
      });
      const minting = mint(pair);
      await waitForLockWaiters(1);
      const ending = users.endEveryAccessOf(String(userId));
      await waitForLockWaiters(2);
      await holdsNewAccessHash.rollback();
      const [issued] = await Promise.all([minting, ending]);
      return issued;
    }

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'end-every-access-race-test',
          email: `${unique('end-every-access-race')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      clientId = unique('end-client').slice(0, 64);
      await db('mcp_oauth_clients').insert({
        client_id: clientId,
        redirect_uris: JSON.stringify(['https://claude.ai/callback']),
        grant_types: JSON.stringify(['authorization_code', 'refresh_token']),
        response_types: JSON.stringify(['code']),
        metadata: JSON.stringify({}),
        client_id_issued_at: Math.floor(NOW.getTime() / 1000),
      });
    });

    afterEach(async () => {
      await db('users').where({ id: userId }).del();
      await db('mcp_oauth_clients').where({ client_id: clientId }).del();
    });

    afterAll(() => db.destroy());

    it('a refresh that rotates first leaves a pair the ending then revokes', async () => {
      const previous = pairFor('previous');
      await db('mcp_refresh_tokens').insert({
        ...previous.refresh,
        scopes: JSON.stringify(previous.refresh.scopes),
      });

      const issued = await mintHeldBehindEndingAccess((pair) =>
        tokens.rotateRefreshToken(previous.refresh.token_hash, pair, NOW)
      );

      expect(issued).toBe(true);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a code redemption that runs first leaves a pair the ending then revokes', async () => {
      const [code] = await db('mcp_authorization_codes')
        .insert({
          code_hash: unique('code'),
          client_id: clientId,
          user_id: userId,
          redirect_uri: 'https://claude.ai/callback',
          code_challenge: 'challenge',
          scopes: JSON.stringify(['mcp']),
          resource: 'https://2anki.net/mcp',
          expires_at: LATER,
        })
        .returning('id');

      const issued = await mintHeldBehindEndingAccess((pair) =>
        tokens.redeemAuthorizationCode(code.id, pair, NOW)
      );

      expect(issued).toBe(true);
      expect(await liveTokenCount()).toBe(0);
    });
  }
);
