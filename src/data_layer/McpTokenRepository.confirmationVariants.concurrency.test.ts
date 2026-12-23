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

type Confirmation =
  | 'markEmailVerifiedKeepingPaidAccess'
  | 'markEmailVerifiedBeforeReset'
  | 'markEmailVerifiedAfterReset';

(RUN_INTEGRATION ? describe : describe.skip)(
  'McpTokenRepository minting against every other owner-row writer (integration)',
  () => {
    const applicationName = `mcp-mint-variants-${process.pid}`;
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
        family_id: '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d',
      };
      return {
        access: { ...shared, token_hash: unique(`${label}-at`) },
        refresh: { ...shared, token_hash: unique(`${label}-rt`) },
      };
    }

    async function seedRefreshToken(pair: NewTokenPair): Promise<void> {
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

    async function rotationHeldBehind<T>(
      ownerRowWriter: () => Promise<T>
    ): Promise<{ issued: boolean; written: T }> {
      const previous = pairFor('previous');
      await seedRefreshToken(previous);
      const pair = pairFor('new');
      const holdsNewAccessHash = await db.transaction();
      await holdsNewAccessHash('mcp_access_tokens').insert({
        ...pair.access,
        scopes: JSON.stringify(pair.access.scopes),
      });
      const minting = tokens.rotateRefreshToken(
        previous.refresh.token_hash,
        pair,
        NOW
      );
      await waitForLockWaiters(1);
      const writing = ownerRowWriter();
      await waitForLockWaiters(2);
      await holdsNewAccessHash.rollback();
      const [issued, written] = await Promise.all([minting, writing]);
      return { issued, written };
    }

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-mint-variants-test',
          email: `${unique('mcp-mint-variants')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: false,
        })
        .returning('id');
      userId = row.id;
      clientId = unique('variant-client').slice(0, 64);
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

    it.each<Confirmation>([
      'markEmailVerifiedKeepingPaidAccess',
      'markEmailVerifiedBeforeReset',
      'markEmailVerifiedAfterReset',
    ])(
      'a refresh that rotates first leaves a pair %s then revokes',
      async (confirmation) => {
        const outcome = await rotationHeldBehind(() =>
          users[confirmation](String(userId))
        );

        expect(outcome).toEqual({ issued: true, written: true });
        expect(await liveTokenCount()).toBe(0);
      }
    );

    it.each<Confirmation>([
      'markEmailVerifiedKeepingPaidAccess',
      'markEmailVerifiedBeforeReset',
      'markEmailVerifiedAfterReset',
    ])(
      'a refresh token %s already revoked issues nothing',
      async (confirmation) => {
        const previous = pairFor('previous');
        await seedRefreshToken(previous);
        await users[confirmation](String(userId));

        const issued = await tokens.rotateRefreshToken(
          previous.refresh.token_hash,
          pairFor('new'),
          NOW
        );

        expect(issued).toBe(false);
        expect(await liveTokenCount()).toBe(0);
      }
    );

    it('an account deleted during a rotation waits, then takes the new pair with it', async () => {
      const outcome = await rotationHeldBehind(() =>
        db('users')
          .where({ id: userId })
          .del()
          .then((deleted) => deleted)
      );

      expect(outcome).toEqual({ issued: true, written: 1 });
      const [left] = await db('mcp_refresh_tokens')
        .where({ user_id: userId })
        .count<{ count: string }[]>('id as count');
      expect(Number(left.count)).toBe(0);
      expect(await liveTokenCount()).toBe(0);
    });
  }
);
