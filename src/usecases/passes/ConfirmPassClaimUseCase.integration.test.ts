import Knex from 'knex';
import KnexConfig from '../../KnexConfig';
import AnonymousPassRepository from '../../data_layer/AnonymousPassRepository';
import PassClaimTokensRepository from '../../data_layer/PassClaimTokensRepository';
import SubscriptionClaimAuditRepository from '../../data_layer/SubscriptionClaimAuditRepository';
import UserPassRepository from '../../data_layer/UserPassRepository';
import hmacToken from '../../lib/misc/hmacToken';
import { ConfirmPassClaimUseCase } from './ConfirmPassClaimUseCase';

process.env.THE_HASHING_SECRET ??= 'test-secret-for-pass-claim-integration';

const DAY_MS = 24 * 60 * 60 * 1000;
const SAMPLE_HASH = 'hashed-pw';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'ConfirmPassClaimUseCase against Postgres (integration)',
  () => {
    const db = Knex(KnexConfig);
    const createdUserIds: number[] = [];
    const createdPassIds: number[] = [];
    let sequence = 0;

    const unique = (prefix: string) =>
      `${prefix}_${process.pid}_${Date.now()}_${sequence++}`;

    async function createUser(): Promise<number> {
      const [row] = await db('users')
        .insert({
          name: 'pass-claim-test',
          email: `${unique('pass-claim-test')}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      createdUserIds.push(row.id);
      return row.id;
    }

    async function seedPassWithLink() {
      const paymentIntentId = unique('pi_claim_test');
      const [pass] = await db('anonymous_passes')
        .insert({
          stripe_session_id: unique('cs_claim_test'),
          kind: '24h',
          expires_at: new Date(Date.now() + 30 * DAY_MS),
          payment_intent_id: paymentIntentId,
          buyer_email_hash: 'buyer-hash',
        })
        .returning('*');
      createdPassIds.push(pass.id);
      const rawToken = unique('raw_token');
      const [token] = await db('pass_claim_tokens')
        .insert({
          user_id: null,
          anonymous_pass_id: pass.id,
          token_hash: hmacToken(rawToken),
          expires_at: new Date(Date.now() + DAY_MS),
        })
        .returning('*');
      return { passId: pass.id as number, tokenId: token.id, rawToken };
    }

    function makeUseCase(
      overrides: {
        anonPassRepo?: AnonymousPassRepository;
        tokensRepo?: PassClaimTokensRepository;
        userPassRepo?: UserPassRepository;
      } = {}
    ) {
      return new ConfirmPassClaimUseCase(
        db,
        overrides.tokensRepo ?? new PassClaimTokensRepository(db),
        overrides.anonPassRepo ?? new AnonymousPassRepository(db),
        overrides.userPassRepo ?? new UserPassRepository(db),
        new SubscriptionClaimAuditRepository(db)
      );
    }

    class ConnectionLost extends Error {}

    class ActivationFails extends AnonymousPassRepository {
      override async activate(): Promise<never> {
        throw new ConnectionLost('activation');
      }
    }

    class GrantFails extends UserPassRepository {
      override async upsertWithAbsoluteExpiry(): Promise<never> {
        throw new ConnectionLost('grant');
      }
    }

    class TokenConsumptionFails extends PassClaimTokensRepository {
      override async markConsumed(): Promise<never> {
        throw new ConnectionLost('token consumption');
      }
    }

    async function stateOf(passId: number, tokenId: number) {
      const pass = await db('anonymous_passes').where({ id: passId }).first();
      const token = await db('pass_claim_tokens')
        .where({ id: tokenId })
        .first();
      const grants = await db('user_passes').where(
        'stripe_payment_intent_id',
        pass.payment_intent_id
      );
      return {
        claimedBy: pass.claimed_by_user_id,
        activatedAt: pass.activated_at,
        tokenConsumedAt: token.consumed_at,
        grants,
      };
    }

    afterEach(async () => {
      await db('pass_claim_tokens')
        .whereIn('anonymous_pass_id', createdPassIds)
        .del();
      await db('user_passes').whereIn('user_id', createdUserIds).del();
      await db('anonymous_passes').whereIn('id', createdPassIds).del();
      await db('subscription_claim_audit')
        .whereIn('user_id', createdUserIds)
        .del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
      createdPassIds.length = 0;
    });

    afterAll(() => db.destroy());

    it('a normal claim grants the pass, links it to the account and spends the link', async () => {
      const userId = await createUser();
      const { passId, tokenId, rawToken } = await seedPassWithLink();

      const outcome = await makeUseCase().execute(userId, rawToken, 'ip', 'eh');

      expect(outcome).toMatchObject({ success: true, passKind: '24h' });
      const state = await stateOf(passId, tokenId);
      expect(state.claimedBy).toBe(userId);
      expect(state.activatedAt).toBeInstanceOf(Date);
      expect(state.tokenConsumedAt).toBeInstanceOf(Date);
      expect(state.grants).toHaveLength(1);
      expect(state.grants[0].user_id).toBe(userId);
    });

    it.each([
      ['activation', { anonPassRepo: new ActivationFails(db) }],
      ['the grant', { userPassRepo: new GrantFails(db) }],
      ['token consumption', { tokensRepo: new TokenConsumptionFails(db) }],
    ])(
      'a failure at %s after the claim leaves nothing written, and a retry grants the pass',
      async (_step, failingRepos) => {
        const userId = await createUser();
        const { passId, tokenId, rawToken } = await seedPassWithLink();

        await expect(
          makeUseCase(failingRepos).execute(userId, rawToken, 'ip', 'eh')
        ).rejects.toBeInstanceOf(ConnectionLost);

        expect(await stateOf(passId, tokenId)).toEqual({
          claimedBy: null,
          activatedAt: null,
          tokenConsumedAt: null,
          grants: [],
        });

        const retry = await makeUseCase().execute(userId, rawToken, 'ip', 'eh');

        expect(retry).toMatchObject({ success: true, passKind: '24h' });
        const after = await stateOf(passId, tokenId);
        expect(after.claimedBy).toBe(userId);
        expect(after.grants).toHaveLength(1);
      }
    );

    it('two accounts confirming the same link at once: one gets the pass, the other already_claimed', async () => {
      const first = await createUser();
      const second = await createUser();
      const { passId, tokenId, rawToken } = await seedPassWithLink();

      const outcomes = await Promise.all([
        makeUseCase().execute(first, rawToken, 'ip', 'eh'),
        makeUseCase().execute(second, rawToken, 'ip', 'eh'),
      ]);

      expect(outcomes.filter((o) => o.success)).toHaveLength(1);
      expect(outcomes.filter((o) => !o.success)).toEqual([
        { success: false, reason: 'already_claimed' },
      ]);
      const state = await stateOf(passId, tokenId);
      expect(state.grants).toHaveLength(1);
      expect(state.grants[0].user_id).toBe(state.claimedBy);
    });

    it('the same account confirming twice at once gets one grant', async () => {
      const userId = await createUser();
      const { passId, tokenId, rawToken } = await seedPassWithLink();

      const outcomes = await Promise.all([
        makeUseCase().execute(userId, rawToken, 'ip', 'eh'),
        makeUseCase().execute(userId, rawToken, 'ip', 'eh'),
      ]);

      expect(outcomes.filter((o) => o.success)).toHaveLength(1);
      const state = await stateOf(passId, tokenId);
      expect(state.claimedBy).toBe(userId);
      expect(state.grants).toHaveLength(1);
    });

    it('a link that was already used cannot claim the pass a second time', async () => {
      const userId = await createUser();
      const other = await createUser();
      const { passId, tokenId, rawToken } = await seedPassWithLink();
      await makeUseCase().execute(userId, rawToken, 'ip', 'eh');

      const replay = await makeUseCase().execute(other, rawToken, 'ip', 'eh');

      expect(replay).toEqual({ success: false, reason: 'already_claimed' });
      const state = await stateOf(passId, tokenId);
      expect(state.claimedBy).toBe(userId);
      expect(state.grants).toHaveLength(1);
    });
  }
);
