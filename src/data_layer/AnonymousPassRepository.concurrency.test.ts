import Knex from 'knex';
import KnexConfig from '../KnexConfig';
import { AnonymousPassRepository } from './AnonymousPassRepository';

const DAY_MS = 24 * 60 * 60 * 1000;

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

(RUN_INTEGRATION ? describe : describe.skip)(
  'AnonymousPassRepository.insert under concurrent webhook deliveries (integration)',
  () => {
    const db = Knex(KnexConfig);
    const createdSessionIds: string[] = [];
    let sequence = 0;

    function passFor(stripeSessionId: string) {
      createdSessionIds.push(stripeSessionId);
      return {
        stripeSessionId,
        kind: '24h' as const,
        expiresAt: new Date(Date.now() + 30 * DAY_MS),
        paymentIntentId: `pi_${stripeSessionId}`,
        buyerEmailHash: 'buyer-hash',
      };
    }

    const nextSession = () =>
      `cs_delivery_test_${process.pid}_${Date.now()}_${sequence++}`;

    afterEach(async () => {
      await db('anonymous_passes')
        .whereIn('stripe_session_id', createdSessionIds)
        .del();
      createdSessionIds.length = 0;
    });

    afterAll(() => db.destroy());

    it('the first delivery of a checkout session reports that it wrote the pass', async () => {
      const repo = new AnonymousPassRepository(db);
      const session = nextSession();

      const result = await repo.insert(passFor(session));

      expect(result.inserted).toBe(true);
      expect(result.pass.stripe_session_id).toBe(session);
    });

    it('a redelivery returns the same pass and reports that it wrote nothing', async () => {
      const repo = new AnonymousPassRepository(db);
      const params = passFor(nextSession());
      const first = await repo.insert(params);

      const redelivery = await repo.insert(params);

      expect(redelivery).toEqual({ pass: first.pass, inserted: false });
    });

    it('deliveries arriving at once: exactly one reports the write, all see one pass', async () => {
      const repo = new AnonymousPassRepository(db);
      const params = passFor(nextSession());

      const results = await Promise.all(
        Array.from({ length: 5 }, () => repo.insert(params))
      );

      expect(results.filter((r) => r.inserted)).toHaveLength(1);
      expect(new Set(results.map((r) => r.pass.id)).size).toBe(1);
      expect(
        await db('anonymous_passes').where(
          'stripe_session_id',
          params.stripeSessionId
        )
      ).toHaveLength(1);
    });
  }
);
