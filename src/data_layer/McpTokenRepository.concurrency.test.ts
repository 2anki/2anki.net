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
const FAMILY = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';

(RUN_INTEGRATION ? describe : describe.skip)(
  'McpTokenRepository minting while a first email confirmation is in flight (integration)',
  () => {
    const applicationName = `mcp-mint-race-${process.pid}`;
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

    async function mintHeldBehind<T>(
      mint: (pair: NewTokenPair) => Promise<boolean>,
      revoke: () => Promise<T>
    ): Promise<{ issued: boolean; revoked: T }> {
      const pair = pairFor('new');
      const holdsNewAccessHash = await db.transaction();
      await holdsNewAccessHash('mcp_access_tokens').insert({
        ...pair.access,
        scopes: JSON.stringify(pair.access.scopes),
      });
      const minting = mint(pair);
      await waitForLockWaiters(1);
      const revoking = revoke();
      await waitForLockWaiters(2);
      await holdsNewAccessHash.rollback();
      const [issued, revoked] = await Promise.all([minting, revoking]);
      return { issued, revoked };
    }

    async function seedCode(): Promise<number> {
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
      return code.id;
    }

    async function mintHeldBehindConfirmation(
      mint: (pair: NewTokenPair) => Promise<boolean>
    ): Promise<{ issued: boolean; confirmed: boolean }> {
      const pair = pairFor('new');
      const holdsNewAccessHash = await db.transaction();
      await holdsNewAccessHash('mcp_access_tokens').insert({
        ...pair.access,
        scopes: JSON.stringify(pair.access.scopes),
      });
      const minting = mint(pair);
      await waitForLockWaiters(1);
      const confirming = users.markEmailVerifiedEndingEarlierAccess(
        String(userId)
      );
      await waitForLockWaiters(2);
      await holdsNewAccessHash.rollback();
      const [issued, confirmed] = await Promise.all([minting, confirming]);
      return { issued, confirmed };
    }

    beforeEach(async () => {
      const [row] = await db('users')
        .insert({
          name: 'mcp-mint-race-test',
          email: `${unique('mcp-mint-race')}@example.com`,
          password: SAMPLE_HASH,
          email_verified: false,
        })
        .returning('id');
      userId = row.id;
      clientId = unique('mint-client').slice(0, 64);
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

    it('a refresh that rotates first leaves a pair the confirmation then revokes', async () => {
      const previous = pairFor('previous');
      await seedRefreshToken(previous);

      const outcome = await mintHeldBehindConfirmation((pair) =>
        tokens.rotateRefreshToken(previous.refresh.token_hash, pair, NOW)
      );

      expect(outcome).toEqual({ issued: true, confirmed: true });
      expect(await liveTokenCount()).toBe(0);
    });

    it('a code redemption that runs first leaves a pair the confirmation then revokes', async () => {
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

      const outcome = await mintHeldBehindConfirmation((pair) =>
        tokens.redeemAuthorizationCode(code.id, pair, NOW)
      );

      expect(outcome).toEqual({ issued: true, confirmed: true });
      expect(await liveTokenCount()).toBe(0);
    });

    it('a refresh that rotates first leaves a pair the grant revocation then revokes', async () => {
      const previous = pairFor('previous');
      await seedRefreshToken(previous);

      const outcome = await mintHeldBehind(
        (pair) =>
          tokens.rotateRefreshToken(previous.refresh.token_hash, pair, NOW),
        () => tokens.revokeAllForUserClient(userId, clientId)
      );

      expect(outcome.issued).toBe(true);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a code redemption that runs first leaves a pair the grant revocation then revokes', async () => {
      const codeId = await seedCode();

      const outcome = await mintHeldBehind(
        (pair) => tokens.redeemAuthorizationCode(codeId, pair, NOW),
        () => tokens.revokeAllForUserClient(userId, clientId)
      );

      expect(outcome.issued).toBe(true);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a refresh that rotates first leaves a pair the family revocation then revokes', async () => {
      const previous = pairFor('previous');
      await seedRefreshToken(previous);

      const outcome = await mintHeldBehind(
        (pair) =>
          tokens.rotateRefreshToken(previous.refresh.token_hash, pair, NOW),
        () => tokens.revokeFamily(userId, clientId, FAMILY)
      );

      expect(outcome.issued).toBe(true);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a family revocation leaves another family of the same user and client live', async () => {
      const other = pairFor('other');
      await seedRefreshToken(pairFor('revoked'));
      await seedRefreshToken({
        ...other,
        refresh: {
          ...other.refresh,
          family_id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        },
      });

      await tokens.revokeFamily(userId, clientId, FAMILY);

      expect(await liveTokenCount()).toBe(1);
      expect(
        (await tokens.findRefreshTokenByHash(other.refresh.token_hash))
          ?.revoked_at
      ).toBeNull();
    });

    it('a family revocation leaves the outstanding codes of that client redeemable', async () => {
      const codeId = await seedCode();

      await tokens.revokeFamily(userId, clientId, FAMILY);

      expect(
        await tokens.redeemAuthorizationCode(codeId, pairFor('late'), NOW)
      ).toBe(true);
    });

    it('a grant revocation consumes the outstanding codes of that client', async () => {
      const codeId = await seedCode();

      await tokens.revokeAllForUserClient(userId, clientId);

      expect(
        await tokens.redeemAuthorizationCode(codeId, pairFor('late'), NOW)
      ).toBe(false);
      expect(await liveTokenCount()).toBe(0);
    });

    it('a refresh token the confirmation already revoked issues nothing', async () => {
      const previous = pairFor('previous');
      await seedRefreshToken(previous);
      await users.markEmailVerifiedEndingEarlierAccess(String(userId));

      const issued = await tokens.rotateRefreshToken(
        previous.refresh.token_hash,
        pairFor('new'),
        NOW
      );

      expect(issued).toBe(false);
      expect(await liveTokenCount()).toBe(0);
    });
  }
);
