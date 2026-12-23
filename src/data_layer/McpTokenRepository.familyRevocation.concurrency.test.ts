import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import { McpTokenRepository, NewTokenPair } from './McpTokenRepository';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;
const NOW = new Date('2030-01-01T12:00:00.000Z');
const LATER = new Date('2030-02-01T12:00:00.000Z');
const SAMPLE_HASH = 'hashed-pw';
const LOCK_WAIT_POLL_MS = 20;
const LOCK_WAIT_LIMIT_MS = 5000;
const FAMILY = '3c9e1a7b-5d2f-4e8a-9b6c-1d0e2f3a4b5c';

(RUN_INTEGRATION ? describe : describe.skip)(
  'McpTokenRepository rotating while a family revocation holds the owner (integration)',
  () => {
    const applicationName = `mcp-family-race-${process.pid}`;
    const db = Knex({
      ...KnexConfig,
      connection: {
        connectionString: process.env.DATABASE_URL,
        application_name: applicationName,
      },
    });
    const tokens = new McpTokenRepository(db);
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

    async function seedPair(pair: NewTokenPair): Promise<void> {
      await db('mcp_access_tokens').insert({
        ...pair.access,
        scopes: JSON.stringify(pair.access.scopes),
      });
      await db('mcp_refresh_tokens').insert({
        ...pair.refresh,
        scopes: JSON.stringify(pair.refresh.scopes),
      });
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

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-family-race-test',
          email: `${unique('mcp-family-race')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: true,
        })
        .returning('id');
      userId = row.id;
      clientId = unique('family-client').slice(0, 64);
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

    it('a refresh behind a family revocation that holds the owner first claims nothing and leaves no live token', async () => {
      const live = pairFor('live');
      await seedPair(live);
      const holdsFamilyAccessRow = await db.transaction();
      await holdsFamilyAccessRow('mcp_access_tokens')
        .where({ token_hash: live.access.token_hash })
        .forUpdate()
        .first('id');

      const revoking = tokens.revokeFamily(userId, clientId, FAMILY);
      await waitForLockWaiters(1);
      const rotating = tokens.rotateRefreshToken(
        live.refresh.token_hash,
        pairFor('next'),
        NOW
      );
      await waitForLockWaiters(2);
      await holdsFamilyAccessRow.commit();
      const [issued] = await Promise.all([rotating, revoking]);

      expect(issued).toBe(false);
      expect(await liveTokenCount()).toBe(0);
    });
  }
);
