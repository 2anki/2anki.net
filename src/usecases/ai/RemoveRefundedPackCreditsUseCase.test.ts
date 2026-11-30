import { vi, type Mock } from 'vitest';
import type StripeTypes from 'stripe';
import { computeAiCreditBalance } from '../../lib/claude/aiCredits/balance';
import { writeAiUsageRow } from '../../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import {
  CreditLedger,
  DAY_MS,
  LEDGER_USER_ID,
  NO_PLAN,
  monthlyPlan,
  noLock,
  serialisingLock,
  usageRow,
} from '../../test/fakes/creditLedger';
import {
  RemoveRefundedPackCreditsUseCase,
  ReversedCharge,
  refundedShareOf,
  unspentCreditsOf,
} from './RemoveRefundedPackCreditsUseCase';

const JUNE = Date.UTC(2026, 5, 1);
const NOW = new Date(Date.UTC(2026, 5, 10));

function setup(planAt = (_at: number) => NO_PLAN) {
  const ledger = new CreditLedger(planAt);
  const sessionsList: Mock = vi.fn().mockResolvedValue({ data: [] });
  const stripe = {
    checkout: { sessions: { list: sessionsList } },
  } as unknown as Pick<StripeTypes, 'checkout'>;
  const sinkRecord = vi.fn();
  const lock = serialisingLock();
  const payerAccount: Mock = vi.fn().mockResolvedValue(LEDGER_USER_ID);
  const useCase = new RemoveRefundedPackCreditsUseCase(
    ledger.refundStore(lock),
    stripe,
    payerAccount,
    { record: sinkRecord }
  );
  const settle = (costUsd: number, at: number) =>
    writeAiUsageRow(
      usageRow(costUsd, at),
      ledger.settlementStore(lock),
      () => new Date(at)
    );
  const raw = async (at = NOW) =>
    (await computeAiCreditBalance(LEDGER_USER_ID, at, ledger.readers()))
      ?.rawCredits ?? null;
  return {
    ledger,
    useCase,
    sessionsList,
    sinkRecord,
    settle,
    raw,
    payerAccount,
  };
}

const PAYER = { customerId: 'cus_1', email: null, metadata: null };

const fullRefund = (paymentIntentId: string | null): ReversedCharge => ({
  paymentIntentId,
  reason: 'refund',
  full: true,
  amountCents: 500,
  reversedCents: 500,
  payer: PAYER,
});

const partialRefund = (
  paymentIntentId: string,
  reversedCents: number
): ReversedCharge => ({
  paymentIntentId,
  reason: 'refund',
  full: false,
  amountCents: 500,
  reversedCents,
  payer: PAYER,
});

describe('RemoveRefundedPackCreditsUseCase', () => {
  it('removes every credit of an unspent pack on a full refund', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 250,
      full: true,
    });
    expect(t.ledger.grantCredits(1)).toBe(0);
    expect(await t.raw()).toBeNull();
    expect(t.sinkRecord).toHaveBeenCalledWith({
      name: 'credits_refunded',
      user_id: LEDGER_USER_ID,
      props: { reason: 'refund', full: true, credits_removed: 250 },
      created_at: NOW,
    });
  });

  it('keeps credits the ledger shows spent', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    await t.settle(1, JUNE + DAY_MS);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 150 });
    expect(t.ledger.grantCredits(1)).toBe(100);
    expect(await t.raw()).toBeCloseTo(0, 6);
  });

  it('counts spend recorded before the ledger through the account balance', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    t.ledger.events.push(usageRow(1, JUNE + DAY_MS));

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 150 });
    expect(await t.raw()).toBeCloseTo(0, 6);
  });

  it('leaves a subscriber the plan and spends no pack credit the plan paid', async () => {
    const t = setup(monthlyPlan(JUNE));
    await t.ledger.buyPack(JUNE, 'pi_1');
    t.ledger.events.push(usageRow(1, JUNE + DAY_MS));
    await t.settle(2.5, JUNE + 2 * DAY_MS);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 200 });
    expect(await t.raw()).toBeCloseTo(0, 6);
  });

  it('removes nothing from a pack already spent', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    await t.settle(2.5, JUNE + DAY_MS);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 0 });
    expect(t.ledger.grantCredits(1)).toBe(250);
  });

  it('removes nothing from an expired pack', async () => {
    const t = setup();
    await t.ledger.buyPack(Date.UTC(2026, 0, 1), 'pi_1');

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 0 });
  });

  it('removes the refunded share of the unspent credits, rounded down', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    await t.settle(1.01, JUNE + DAY_MS);

    const outcome = await t.useCase.execute(partialRefund('pi_1', 200), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 59,
      full: false,
    });
  });

  it('removes the rest when a later refund covers the rest', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');

    await t.useCase.execute(partialRefund('pi_1', 200), NOW);
    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 150 });
    expect(t.ledger.grantCredits(1)).toBe(0);
  });

  it.each([
    ['a full refund', fullRefund('pi_1')],
    ['a partial refund', partialRefund('pi_1', 200)],
  ])('changes nothing when %s is delivered twice', async (_case, charge) => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');

    await t.useCase.execute(charge, NOW);
    const after = t.ledger.grantCredits(1);
    const outcome = await t.useCase.execute(charge, NOW);

    expect(outcome).toEqual({ status: 'already_applied' });
    expect(t.ledger.grantCredits(1)).toBe(after);
    expect(t.sinkRecord).toHaveBeenCalledTimes(1);
  });

  it('removes every unspent credit when a dispute is lost', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');

    const outcome = await t.useCase.execute(
      { ...fullRefund('pi_1'), reason: 'dispute' },
      NOW
    );

    expect(outcome).toMatchObject({ creditsRemoved: 250 });
  });

  it('takes only the refunded pack when another is held', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    await t.ledger.buyPack(JUNE + DAY_MS, 'pi_2');
    await t.settle(1, JUNE + 2 * DAY_MS);

    const outcome = await t.useCase.execute(fullRefund('pi_2'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 250 });
    expect(t.ledger.grantCredits(1)).toBe(250);
    expect(await t.raw()).toBeCloseTo(150, 6);
  });

  it('answers a charge with no payment intent without reading anything', async () => {
    const t = setup();

    expect(await t.useCase.execute(fullRefund(null), NOW)).toEqual({
      status: 'no_payment_intent',
    });
    expect(t.sessionsList).not.toHaveBeenCalled();
  });

  it('takes from a refunded pack only what spend before the ledger left it, not a later pack', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_a');
    t.ledger.events.push(usageRow(0.3, JUNE + DAY_MS));
    await t.ledger.buyPack(JUNE + 2 * DAY_MS, 'pi_b');
    expect(await t.raw()).toBeCloseTo(470, 6);

    const outcome = await t.useCase.execute(fullRefund('pi_a'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 220 });
    expect(t.ledger.grantCredits(2)).toBe(250);
    expect(await t.raw()).toBeCloseTo(250, 6);
  });

  it("takes from a subscriber's refunded pack only what spend before the ledger left it, not a later pack", async () => {
    const t = setup(monthlyPlan(JUNE));
    await t.ledger.buyPack(JUNE, 'pi_a');
    t.ledger.events.push(usageRow(3.4, JUNE + DAY_MS));
    await t.ledger.buyPack(JUNE + 2 * DAY_MS, 'pi_b');
    expect(await t.raw()).toBeCloseTo(460, 6);

    const outcome = await t.useCase.execute(fullRefund('pi_a'), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 210 });
    expect(t.ledger.grantCredits(2)).toBe(250);
    expect(await t.raw()).toBeCloseTo(250, 6);
  });

  it('takes from a pack only what it holds after spend before the ledger overran the plan in the period the pack was bought', async () => {
    const t = setup(monthlyPlan(JUNE));
    await t.ledger.buyPack(JUNE, 'pi_a');
    t.ledger.events.push(usageRow(4, JUNE + DAY_MS));
    await t.ledger.buyPack(JUNE + 2 * DAY_MS, 'pi_b');
    await t.settle(2, JUNE + 3 * DAY_MS);
    const JULY_2 = new Date(Date.UTC(2026, 6, 2));
    expect(await t.raw(JULY_2)).toBeCloseTo(600, 6);

    const outcome = await t.useCase.execute(fullRefund('pi_b'), JULY_2);

    expect(outcome).toMatchObject({ creditsRemoved: 200 });
    expect(t.ledger.grantCredits(1)).toBe(250);
    expect(await t.raw(JULY_2)).toBeCloseTo(400, 6);
  });

  describe('spend recorded before the ledger, after a plan reset', () => {
    const JULY_2 = new Date(Date.UTC(2026, 6, 2));

    it('removes a pack in full once a reset forgot what that spend drew from it, leaving the plan alone', async () => {
      const t = setup(monthlyPlan(JUNE));
      await t.ledger.buyPack(JUNE, 'pi_a');
      t.ledger.events.push(usageRow(4, JUNE + DAY_MS));

      const outcome = await t.useCase.execute(fullRefund('pi_a'), JULY_2);

      expect(outcome).toMatchObject({ creditsRemoved: 250 });
      expect(await t.raw(JULY_2)).toBeCloseTo(300, 6);
    });

    it('stamps the next period on the older pack and refunds the newer pack in full, because spend before the ledger is forgotten at a reset', async () => {
      const t = setup(monthlyPlan(JUNE));
      await t.ledger.buyPack(JUNE, 'pi_a');
      t.ledger.events.push(usageRow(4, JUNE + DAY_MS));
      await t.ledger.buyPack(Date.UTC(2026, 6, 2), 'pi_b');
      const AUGUST_2 = Date.UTC(2026, 7, 2);
      await t.settle(5, AUGUST_2);

      expect(t.ledger.events[1].props).toMatchObject({
        bought_credits: 200,
        bought_credit_grants: { '1': 200 },
      });
      const AUGUST_3 = new Date(Date.UTC(2026, 7, 3));
      const outcome = await t.useCase.execute(fullRefund('pi_b'), AUGUST_3);

      expect(outcome).toMatchObject({ creditsRemoved: 250 });
      expect(await t.raw(AUGUST_3)).toBeCloseTo(50, 6);
    });
  });

  it('rounds a partial refund down once, from the exact credits the ledger shows', async () => {
    const t = setup(monthlyPlan(JUNE));
    await t.ledger.buyPack(JUNE, 'pi_a');
    await t.settle(3.491, JUNE + DAY_MS);

    const outcome = await t.useCase.execute(partialRefund('pi_a', 499), NOW);

    expect(outcome).toMatchObject({ creditsRemoved: 200 });
  });

  it('records the refund only after the removal is committed', async () => {
    const steps: string[] = [];
    const t = setup();
    await t.ledger.buyPack(JUNE, 'pi_1');
    const store = t.ledger.refundStore(serialisingLock());
    const committing = {
      ...store,
      withAccountLock: async <T>(
        userId: number,
        run: Parameters<typeof store.withAccountLock<T>>[1]
      ) => {
        const result = await store.withAccountLock(userId, run);
        steps.push('committed');
        return result;
      },
    };
    const useCase = new RemoveRefundedPackCreditsUseCase(
      committing,
      { checkout: { sessions: { list: vi.fn() } } } as unknown as Pick<
        StripeTypes,
        'checkout'
      >,
      async () => LEDGER_USER_ID,
      { record: () => steps.push('recorded') }
    );

    await useCase.execute(fullRefund('pi_1'), NOW);

    expect(steps).toEqual(['committed', 'recorded']);
  });

  describe('a refund that is not for a pack', () => {
    it.each([
      ['a payer on no account', null],
      [
        'an account with no pack bought before packs stored their payment',
        LEDGER_USER_ID,
      ],
    ])('is answered from the database alone for %s', async (_case, account) => {
      const t = setup();
      await t.ledger.buyPack(JUNE, 'pi_1');
      t.payerAccount.mockResolvedValue(account);
      t.sessionsList.mockRejectedValue(new Error('stripe down'));

      const outcome = await t.useCase.execute(fullRefund('pi_invoice'), NOW);

      expect(outcome).toEqual({ status: 'not_a_pack' });
      expect(t.sessionsList).not.toHaveBeenCalled();
      expect(t.ledger.grantCredits(1)).toBe(250);
    });

    it('never asks Stripe for a dispute, which names no payer', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);

      const outcome = await t.useCase.execute(
        { ...fullRefund('pi_old'), reason: 'dispute', payer: null },
        NOW
      );

      expect(outcome).toEqual({ status: 'not_a_pack' });
      expect(t.sessionsList).not.toHaveBeenCalled();
      expect(t.payerAccount).not.toHaveBeenCalled();
    });
  });

  describe('a pack bought before packs stored their payment', () => {
    it('is found through its Checkout Session and linked', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.sessionsList.mockResolvedValue({
        data: [
          {
            id: 'cs_1',
            payment_intent: 'pi_old',
            metadata: { credit_pack: '1' },
          },
        ],
      });

      const outcome = await t.useCase.execute(fullRefund('pi_old'), NOW);

      expect(outcome).toMatchObject({ creditsRemoved: 250 });
      expect(t.sessionsList).toHaveBeenCalledWith(
        { payment_intent: 'pi_old', limit: 1 },
        { timeout: 4000, maxNetworkRetries: 0 }
      );
      expect(t.ledger.grants.grants[0].paymentIntentId).toBe('pi_old');
    });

    it.each([
      ['no session', []],
      [
        'a session for another product',
        [
          {
            id: 'cs_1',
            payment_intent: 'pi_old',
            metadata: { pass_kind: '7d' },
          },
        ],
      ],
      [
        'a session that charged another payment',
        [
          {
            id: 'cs_1',
            payment_intent: 'pi_other',
            metadata: { credit_pack: '1' },
          },
        ],
      ],
    ])('is left alone when Stripe returns %s', async (_case, data) => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.sessionsList.mockResolvedValue({ data });

      const outcome = await t.useCase.execute(fullRefund('pi_old'), NOW);

      expect(outcome).toEqual({ status: 'not_a_pack' });
      expect(t.ledger.grantCredits(1)).toBe(250);
      expect(t.ledger.grants.grants[0].paymentIntentId).toBeNull();
    });

    it('is left alone when the session names a pack of another account', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.payerAccount.mockResolvedValue(99);
      await t.ledger.grants.insertPackGrant({
        userId: 99,
        amountCredits: 250,
        expiresAt: new Date(JUNE + 90 * DAY_MS),
        stripeSessionId: 'cs_other',
        paymentIntentId: null,
      });
      t.sessionsList.mockResolvedValue({
        data: [
          {
            id: 'cs_1',
            payment_intent: 'pi_old',
            metadata: { credit_pack: '1' },
          },
        ],
      });

      const outcome = await t.useCase.execute(fullRefund('pi_old'), NOW);

      expect(outcome).toEqual({ status: 'not_a_pack' });
      expect(t.ledger.grantCredits(1)).toBe(250);
    });

    it('throws when Stripe is down so the webhook answers 500, and removes nothing', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.sessionsList.mockRejectedValue(new Error('stripe down'));

      await expect(
        t.useCase.execute(fullRefund('pi_old'), NOW)
      ).rejects.toThrow('stripe down');
      expect(t.ledger.grantCredits(1)).toBe(250);
    });

    it('throws on a timeout so the webhook answers 500 and Stripe retries', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.sessionsList.mockRejectedValue(
        Object.assign(new Error('Request aborted due to timeout'), {
          type: 'StripeConnectionError',
        })
      );

      await expect(
        t.useCase.execute(fullRefund('pi_old'), NOW)
      ).rejects.toThrow('timeout');
      expect(t.sessionsList).toHaveBeenCalledTimes(1);
      expect(t.ledger.grantCredits(1)).toBe(250);
    });

    it('tries once more after a rate limit', async () => {
      const t = setup();
      await t.ledger.buyPack(JUNE, null);
      t.sessionsList
        .mockRejectedValueOnce(
          Object.assign(new Error('rate limited'), {
            type: 'StripeRateLimitError',
          })
        )
        .mockResolvedValueOnce({
          data: [
            {
              id: 'cs_1',
              payment_intent: 'pi_old',
              metadata: { credit_pack: '1' },
            },
          ],
        });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const outcome = await t.useCase.execute(fullRefund('pi_old'), NOW);

      expect(outcome).toMatchObject({ creditsRemoved: 250 });
      expect(t.sessionsList).toHaveBeenCalledTimes(2);
      vi.restoreAllMocks();
    });
  });
});

describe('a refund and a settlement at the same moment', () => {
  const JULY_2 = new Date(Date.UTC(2026, 6, 2));

  async function race(lock: typeof noLock) {
    let tick = 0;
    const ledger = new CreditLedger(
      monthlyPlan(JUNE),
      () => new Promise((resolve) => setTimeout(resolve, (tick++ % 3) * 2))
    );
    await ledger.buyPack(JUNE, 'pi_1');
    const settle = (costUsd: number, at: number) =>
      writeAiUsageRow(
        usageRow(costUsd, at),
        ledger.settlementStore(lock),
        () => new Date(at)
      );
    await settle(3, JUNE + DAY_MS);
    await settle(1.5, JUNE + 2 * DAY_MS);
    const useCase = new RemoveRefundedPackCreditsUseCase(
      ledger.refundStore(lock),
      { checkout: { sessions: { list: vi.fn() } } } as unknown as Pick<
        StripeTypes,
        'checkout'
      >,
      async () => LEDGER_USER_ID
    );

    await Promise.all([
      settle(0.8, NOW.getTime()),
      useCase.execute(partialRefund('pi_1', 250), NOW),
    ]);

    return (
      (await computeAiCreditBalance(LEDGER_USER_ID, JULY_2, ledger.readers()))
        ?.rawCredits ?? 0
    );
  }

  it('lands on what one order or the other would give', async () => {
    const settledFirst = 300 + 10;
    const refundedFirst = 300 + 0;

    const afterReset = await race(serialisingLock());

    expect([settledFirst, refundedFirst]).toContainEqual(
      Math.round(afterReset)
    );
  });
});

describe('the time a refund may take', () => {
  afterEach(() => vi.useRealTimers());

  it('gives up at 8 s with nothing removed when Stripe answers slowly', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const t = setup();
    await t.ledger.buyPack(JUNE, null);
    t.sessionsList.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                data: [
                  {
                    id: 'cs_1',
                    payment_intent: 'pi_old',
                    metadata: { credit_pack: '1' },
                  },
                ],
              }),
            10_000
          )
        )
    );

    const outcome = t.useCase.execute(fullRefund('pi_old'), NOW);
    const settled = expect(outcome).rejects.toMatchObject({
      name: 'PackReversalDeadlineError',
    });
    await vi.advanceTimersByTimeAsync(8_000);
    await settled;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(t.ledger.grantCredits(1)).toBe(250);
    expect(t.ledger.grants.grants[0].paymentIntentId).toBeNull();
  });

  it('caps the Stripe read and the removal at the time left', async () => {
    const t = setup();
    await t.ledger.buyPack(JUNE, null);
    t.sessionsList.mockResolvedValue({
      data: [
        {
          id: 'cs_1',
          payment_intent: 'pi_old',
          metadata: { credit_pack: '1' },
        },
      ],
    });

    await t.useCase.execute(fullRefund('pi_old'), NOW);

    const [, options] = t.sessionsList.mock.calls[0] as [
      unknown,
      { timeout: number },
    ];
    expect(options.timeout).toBeLessThanOrEqual(4000);
    expect(t.ledger.statementLimits).toHaveLength(1);
    expect(t.ledger.statementLimits[0]).toBeGreaterThan(0);
    expect(t.ledger.statementLimits[0]).toBeLessThanOrEqual(8000);
  });
});

describe('refundedShareOf', () => {
  it('never rounds a share up, over 10 000 random amounts', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 10_000; i += 1) {
      const unspent = Math.floor(random() * 2001);
      const stillPaid = 1 + Math.floor(random() * 100_000);
      const returned = 1 + Math.floor(random() * stillPaid);
      const removed = refundedShareOf(unspent, returned, stillPaid);
      const exact = BigInt(unspent) * BigInt(returned);
      expect(BigInt(removed) * BigInt(stillPaid) <= exact).toBe(true);
      expect(BigInt(removed + 1) * BigInt(stillPaid) > exact).toBe(true);
    }
  });

  it("computes the share at millionth precision, the ledger's", () => {
    expect(refundedShareOf(2.9, 10, 29)).toBe(1);
  });

  it('never removes more over several partial refunds than one full refund would', () => {
    let seed = 3;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 10_000; i += 1) {
      const unspent = Math.round(random() * 250_000_000) / 1e6;
      let left = unspent;
      let refunded = 0;
      let removed = 0;
      while (refunded < 500) {
        const to = Math.min(500, refunded + 1 + Math.floor(random() * 200));
        const take =
          to === 500
            ? Math.floor(left)
            : refundedShareOf(left, to - refunded, 500 - refunded);
        removed += take;
        left -= take;
        refunded = to;
      }
      expect(removed).toBeLessThanOrEqual(Math.floor(unspent));
    }
  });

  it.each([
    [90, 7, 10, 63],
    [55, 3, 11, 15],
    [55, 6, 11, 30],
  ])(
    'gives %i × %i ÷ %i exactly as %i, where a floating-point share drifts',
    (unspent, returned, stillPaid, expected) => {
      expect(refundedShareOf(unspent, returned, stillPaid)).toBe(expected);
    }
  );
});

describe('unspentCreditsOf', () => {
  const pack = (id: number, creditsLeft: number, expiresDay: number) => ({
    id,
    creditsLeft,
    expiresAt: new Date(JUNE + expiresDay * DAY_MS),
  });

  it("keeps the plan's own credits out when an earlier pack was charged past its credits", () => {
    const earlierOvercharged = pack(1, -40, 50);
    const refunded = pack(2, 250, 80);

    expect(
      unspentCreditsOf(refunded, [earlierOvercharged, refunded], 310, 250)
    ).toBe(210);
  });
});
