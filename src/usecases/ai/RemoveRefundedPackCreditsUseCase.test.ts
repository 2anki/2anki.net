import { vi, type Mock } from 'vitest';
import type StripeTypes from 'stripe';
import { InMemoryAiCreditGrantsRepository } from '../../data_layer/AiCreditGrantsRepository';
import {
  AiCreditBalanceReaders,
  computeAiCreditBalance,
} from '../../lib/claude/aiCredits/balance';
import { PlanInputs } from '../../lib/claude/aiCredits/allowance';
import { packCreditsLeftNow } from '../../lib/claude/aiCredits/packCreditsLeft';
import {
  RemoveRefundedPackCreditsUseCase,
  ReversedCharge,
} from './RemoveRefundedPackCreditsUseCase';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-06-10T12:00:00.000Z');
const USER_ID = 42;

const noPlan: PlanInputs = {
  passes: [],
  subscriptions: [],
  patreon: false,
  ankifyAccess: false,
};

const subscriber: PlanInputs = {
  ...noPlan,
  subscriptions: [
    {
      periodStart: new Date('2026-06-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-01T00:00:00.000Z'),
      unitAmount: 799,
    },
  ],
};

interface Spend {
  at: Date;
  usd: number;
}

function setup(plan: PlanInputs = noPlan) {
  const grants = new InMemoryAiCreditGrantsRepository();
  const boughtAt = new Map<string, Date>();
  const spends: Spend[] = [];
  const sessionsList: Mock = vi.fn().mockResolvedValue({ data: [] });
  const stripe = {
    checkout: { sessions: { list: sessionsList } },
  } as unknown as Pick<StripeTypes, 'checkout'>;
  const sinkRecord = vi.fn();

  const activeAt = (now: Date) =>
    grants.grants.filter(
      (grant) =>
        grant.userId === USER_ID && grant.expiresAt.getTime() > now.getTime()
    );
  const readers: AiCreditBalanceReaders = {
    getPlanInputs: async () => plan,
    sumActiveCredits: async (_userId, now) =>
      activeAt(now).reduce((sum, grant) => sum + grant.amountCredits, 0),
    sumActivePurchasedCredits: async (_userId, now) =>
      activeAt(now).reduce((sum, grant) => sum + grant.amountCredits, 0),
    activeGrantWindow: async (_userId, now) => {
      const active = activeAt(now);
      if (active.length === 0) return null;
      return {
        windowStart: new Date(
          Math.min(
            ...active.map((g) => boughtAt.get(g.dedupeKey)?.getTime() ?? 0)
          )
        ),
        windowEnd: new Date(
          Math.max(...active.map((g) => g.expiresAt.getTime()))
        ),
      };
    },
    userCostSince: async (_userId, since) =>
      spends
        .filter((spend) => spend.at.getTime() >= since.getTime())
        .reduce((sum, spend) => sum + spend.usd, 0),
  };

  const useCase = new RemoveRefundedPackCreditsUseCase(
    grants,
    stripe,
    (userId, now) => packCreditsLeftNow(userId, now, readers),
    { record: sinkRecord }
  );

  async function buyPack(
    sessionId: string,
    paymentIntentId: string | null,
    bought: string,
    credits = 250
  ) {
    const at = new Date(bought);
    boughtAt.set(sessionId, at);
    await grants.insertPackGrant({
      userId: USER_ID,
      amountCredits: credits,
      expiresAt: new Date(at.getTime() + 90 * DAY_MS),
      stripeSessionId: sessionId,
      paymentIntentId,
    });
  }

  function spend(at: string, credits: number) {
    spends.push({ at: new Date(at), usd: credits / 100 });
  }

  const balanceCredits = async () =>
    (await computeAiCreditBalance(USER_ID, NOW, readers))?.credits ?? null;

  return {
    grants,
    useCase,
    sessionsList,
    sinkRecord,
    buyPack,
    spend,
    balanceCredits,
  };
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
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 250,
      full: true,
    });
    expect(t.grants.grants[0].amountCredits).toBe(0);
    expect(await t.balanceCredits()).toBeNull();
    expect(t.sinkRecord).toHaveBeenCalledWith({
      name: 'credits_refunded',
      user_id: USER_ID,
      props: { reason: 'refund', full: true, credits_removed: 250 },
      created_at: NOW,
    });
  });

  it('keeps credits already spent and never leaves a negative balance', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 100);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 150,
      full: true,
    });
    expect(t.grants.grants[0].amountCredits).toBe(100);
    expect(await t.balanceCredits()).toBe(0);
  });

  it('removes nothing from a pack that is already spent', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 260);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 0,
      full: true,
    });
    expect(t.grants.grants[0].amountCredits).toBe(250);
  });

  it('removes the refunded share of the unspent credits, rounded down', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 101);

    const outcome = await t.useCase.execute(partialRefund('pi_1', 200), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 59,
      full: false,
    });
    expect(t.grants.grants[0].amountCredits).toBe(191);
  });

  it('removes the rest of the unspent credits when a later refund covers the rest', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');

    await t.useCase.execute(partialRefund('pi_1', 200), NOW);
    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 150,
      full: true,
    });
    expect(t.grants.grants[0].amountCredits).toBe(0);
  });

  it('takes a second partial refund as its share of what was still paid for', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');

    await t.useCase.execute(partialRefund('pi_1', 100), NOW);
    const outcome = await t.useCase.execute(partialRefund('pi_1', 300), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 100,
      full: false,
    });
    expect(t.grants.grants[0].amountCredits).toBe(100);
  });

  it.each([
    ['a full refund', fullRefund('pi_1')],
    ['a partial refund', partialRefund('pi_1', 200)],
  ])('changes nothing when %s is delivered twice', async (_case, charge) => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');

    await t.useCase.execute(charge, NOW);
    const afterFirst = t.grants.grants[0].amountCredits;
    const outcome = await t.useCase.execute(charge, NOW);

    expect(outcome).toEqual({ status: 'already_applied' });
    expect(t.grants.grants[0].amountCredits).toBe(afterFirst);
    expect(t.sinkRecord).toHaveBeenCalledTimes(1);
  });

  it('removes every unspent credit when a dispute is lost', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 40);

    const outcome = await t.useCase.execute(
      {
        paymentIntentId: 'pi_1',
        reason: 'dispute',
        full: true,
        amountCents: 500,
        reversedCents: 500,
      },
      NOW
    );

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 210,
      full: true,
    });
    expect(t.sinkRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        props: { reason: 'dispute', full: true, credits_removed: 210 },
      })
    );
  });

  it('ignores a refund for something that is not a pack', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');
    t.sessionsList.mockResolvedValue({
      data: [{ id: 'cs_pass', metadata: { pass_kind: '7d' } }],
    });

    const outcome = await t.useCase.execute(fullRefund('pi_other'), NOW);

    expect(outcome).toEqual({ status: 'not_a_pack' });
    expect(t.sessionsList).toHaveBeenCalledWith({
      payment_intent: 'pi_other',
      limit: 1,
    });
    expect(t.grants.grants[0].amountCredits).toBe(250);
    expect(t.sinkRecord).not.toHaveBeenCalled();
  });

  it('finds a pack bought before packs carried their payment intent', async () => {
    const t = setup();
    await t.buyPack('cs_old', null, '2026-06-01T00:00:00.000Z');
    t.sessionsList.mockResolvedValue({
      data: [{ id: 'cs_old', metadata: { credit_pack: '1', user_id: '42' } }],
    });

    const outcome = await t.useCase.execute(fullRefund('pi_old'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 250,
      full: true,
    });
    expect(t.grants.grants[0].paymentIntentId).toBe('pi_old');
  });

  it('reads no Stripe session for a pack already linked to its payment', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-06-01T00:00:00.000Z');

    await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(t.sessionsList).not.toHaveBeenCalled();
  });

  it('answers a charge with no payment intent without reading anything', async () => {
    const t = setup();

    const outcome = await t.useCase.execute(fullRefund(null), NOW);

    expect(outcome).toEqual({ status: 'no_payment_intent' });
    expect(t.sessionsList).not.toHaveBeenCalled();
  });

  describe('with several packs', () => {
    it('counts spend against the pack that expires first', async () => {
      const t = setup();
      await t.buyPack('cs_1', 'pi_1', '2026-05-20T00:00:00.000Z');
      await t.buyPack('cs_2', 'pi_2', '2026-06-01T00:00:00.000Z');
      t.spend('2026-06-05T00:00:00.000Z', 100);

      const older = await t.useCase.execute(fullRefund('pi_1'), NOW);

      expect(older).toEqual({
        status: 'removed',
        creditsRemoved: 150,
        full: true,
      });
      expect(t.grants.grants[1].amountCredits).toBe(250);
      expect(await t.balanceCredits()).toBe(250);
    });

    it('takes the whole of a later pack while an earlier one was being spent', async () => {
      const t = setup();
      await t.buyPack('cs_1', 'pi_1', '2026-05-20T00:00:00.000Z');
      await t.buyPack('cs_2', 'pi_2', '2026-06-01T00:00:00.000Z');
      t.spend('2026-06-05T00:00:00.000Z', 100);

      const newer = await t.useCase.execute(fullRefund('pi_2'), NOW);

      expect(newer).toEqual({
        status: 'removed',
        creditsRemoved: 250,
        full: true,
      });
      expect(await t.balanceCredits()).toBe(150);
    });
  });

  it('removes nothing from an expired pack', async () => {
    const t = setup();
    await t.buyPack('cs_1', 'pi_1', '2026-01-01T00:00:00.000Z');

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 0,
      full: true,
    });
    expect(t.grants.grants[0].amountCredits).toBe(250);
  });

  it('leaves the plan allowance alone for a subscriber', async () => {
    const t = setup(subscriber);
    await t.buyPack('cs_1', 'pi_1', '2026-06-02T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 100);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 250,
      full: true,
    });
    expect(await t.balanceCredits()).toBe(200);
  });

  it('takes from a subscriber only the pack credits left past the plan', async () => {
    const t = setup(subscriber);
    await t.buyPack('cs_1', 'pi_1', '2026-06-02T00:00:00.000Z');
    t.spend('2026-06-05T00:00:00.000Z', 400);

    const outcome = await t.useCase.execute(fullRefund('pi_1'), NOW);

    expect(outcome).toEqual({
      status: 'removed',
      creditsRemoved: 150,
      full: true,
    });
    expect(await t.balanceCredits()).toBe(0);
  });
});
