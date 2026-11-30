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
  const useCase = new RemoveRefundedPackCreditsUseCase(
    ledger.refundStore(lock),
    stripe,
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
  return { ledger, useCase, sessionsList, sinkRecord, settle, raw };
}

const fullRefund = (paymentIntentId: string | null): ReversedCharge => ({
  paymentIntentId,
  reason: 'refund',
  full: true,
  amountCents: 500,
  reversedCents: 500,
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
      >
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
