import { vi } from 'vitest';
import type { EventRow } from '../../../data_layer/EventsRepository';
import { PlanInputs } from './allowance';
import { GrantCreditsLeft } from './balance';
import {
  UsageSettlementStore,
  writeAiUsageRow,
} from './settleUsageOnBoughtCredits';

const RECORDED_AT = new Date('2026-06-10T12:00:00.000Z');
const SETTLED_AT = new Date('2026-06-10T12:00:01.000Z');

const subscriber: PlanInputs = {
  passes: [],
  subscriptions: [
    {
      periodStart: new Date('2026-06-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-01T00:00:00.000Z'),
      unitAmount: 799,
    },
  ],
  patreon: false,
  ankifyAccess: false,
};

function usage(props: Record<string, unknown>, userId: number | null = 7) {
  return {
    name: 'ai_usage_recorded',
    user_id: userId,
    props: { surface: 'chat', cost_usd: 0.6, ...props },
    created_at: RECORDED_AT,
  } satisfies EventRow;
}

function storeWith(options: {
  grants: GrantCreditsLeft[];
  planSpentUsd?: number;
  plan?: PlanInputs;
  lockFailures?: number;
  grantReadFailures?: number;
}) {
  let lockFailuresLeft = options.lockFailures ?? 0;
  let grantReadFailuresLeft = options.grantReadFailures ?? 0;
  const plain: EventRow[] = [];
  const locked: EventRow[] = [];
  const lockedFor: number[] = [];
  const store: UsageSettlementStore = {
    activeGrantsLeft: async () => {
      if (grantReadFailuresLeft > 0) {
        grantReadFailuresLeft -= 1;
        throw new Error('db down');
      }
      return options.grants;
    },
    insert: async (row) => {
      plain.push(row);
    },
    withAccountLock: async (userId, settle) => {
      lockedFor.push(userId);
      if (lockFailuresLeft > 0) {
        lockFailuresLeft -= 1;
        throw new Error('lock timeout');
      }
      await settle({
        readers: {
          getPlanInputs: async () => options.plan ?? subscriber,
          activeGrantsLeft: async () => options.grants,
          userCostSplitSince: async () => ({
            costUsd: options.planSpentUsd ?? 0,
            boughtCredits: 0,
          }),
        },
        insert: async (row) => {
          locked.push(row);
        },
      });
    },
  };
  return { store, plain, locked, lockedFor };
}

const pack = (id: number, expires: string, creditsLeft = 250) => ({
  id,
  expiresAt: new Date(expires),
  creditsLeft,
});

describe('writeAiUsageRow', () => {
  it.each([
    ['a refusal', usage({ billable: false })],
    ['a gift-paid call', usage({ gift_id: 3 })],
    ['a signed-out pass call', usage({}, null)],
    ['another event', { ...usage({}), name: 'conversion_succeeded' }],
  ])('writes %s as it is, with no split', async (_case, row) => {
    const t = storeWith({ grants: [pack(1, '2026-08-01')] });

    await writeAiUsageRow(row, t.store, () => SETTLED_AT);

    expect(t.plain).toEqual([row]);
    expect(t.lockedFor).toEqual([]);
  });

  it('writes a charge of an account with no grant as it is', async () => {
    const t = storeWith({ grants: [] });

    await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

    expect(t.plain).toEqual([usage({})]);
    expect(t.lockedFor).toEqual([]);
  });

  it('charges the plan first and stamps a zero bought part', async () => {
    const t = storeWith({ grants: [pack(1, '2026-08-01')] });

    await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

    expect(t.lockedFor).toEqual([7]);
    expect(t.locked).toEqual([
      {
        ...usage({}),
        created_at: SETTLED_AT,
        props: { ...usage({}).props, bought_credits: 0 },
      },
    ]);
  });

  it('charges a call admitted on bought credits to the packs while the plan still has credits', async () => {
    const t = storeWith({
      grants: [pack(2, '2026-09-01'), pack(1, '2026-08-01', 30)],
    });
    const paidWithBought = usage({ paid_with: 'bought_credits' });

    await writeAiUsageRow(paidWithBought, t.store, () => SETTLED_AT);

    expect(t.locked[0].props).toMatchObject({
      bought_credits: 60,
      bought_credit_grants: { '1': 30, '2': 30 },
    });
  });

  it.each([
    ['stamped', { paid_with: 'bought_credits' }],
    ['unstamped', {}],
  ])(
    'charges a %s call of an account with no plan to the packs alike',
    async (_case, props) => {
      const t = storeWith({
        grants: [pack(1, '2026-08-01')],
        plan: {
          passes: [],
          subscriptions: [],
          patreon: false,
          ankifyAccess: false,
        },
      });

      await writeAiUsageRow(usage(props), t.store, () => SETTLED_AT);

      expect(t.locked[0].props).toMatchObject({
        bought_credits: 60,
        bought_credit_grants: { '1': 60 },
      });
    }
  );

  it('charges what the plan cannot pay to the pack that expires first', async () => {
    const t = storeWith({
      grants: [pack(2, '2026-09-01'), pack(1, '2026-08-01', 30)],
      planSpentUsd: 2.8,
    });

    await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

    expect(t.locked[0].props).toMatchObject({
      bought_credits: 40,
      bought_credit_grants: { '1': 30, '2': 10 },
    });
  });

  it.each([
    'conversion',
    'pdf_page_vision',
    'file_conversion',
    'chat',
    'chat_tagging',
    'photo_to_deck',
    'note_type_ai',
  ])('splits a %s charge the same way', async (surface) => {
    const t = storeWith({ grants: [pack(1, '2026-08-01')], planSpentUsd: 3 });

    await writeAiUsageRow(usage({ surface }), t.store, () => SETTLED_AT);

    expect(t.locked[0].props).toMatchObject({
      surface,
      bought_credits: 60,
      bought_credit_grants: { '1': 60 },
    });
  });

  describe('when the split fails', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    it('tries once more and writes the split when that works', async () => {
      const t = storeWith({
        grants: [pack(1, '2026-08-01')],
        planSpentUsd: 3,
        lockFailures: 1,
      });

      await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

      expect(t.plain).toEqual([]);
      expect(t.locked).toHaveLength(1);
      expect(t.locked[0].props).toMatchObject({
        bought_credits: 60,
        bought_credit_grants: { '1': 60 },
      });
    });

    it('charges the plan in full and a pack share after a second failure', async () => {
      const t = storeWith({
        grants: [pack(1, '2026-08-01'), pack(2, '2026-09-01')],
        lockFailures: 2,
      });

      await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

      expect(t.locked).toEqual([]);
      expect(t.plain).toEqual([
        {
          ...usage({}),
          props: {
            ...usage({}).props,
            bought_credit_grants: { '2': 60 },
            bought_credits_split_failed: true,
          },
        },
      ]);
    });

    it.each([
      [
        'spreads the pack share from the last grant back',
        [pack(1, '2026-08-01'), pack(2, '2026-09-01', 20)],
        { bought_credit_grants: { '2': 20, '1': 40 } },
      ],
      [
        'caps the pack share at what the grants had left',
        [pack(1, '2026-08-01', 15)],
        { bought_credit_grants: { '1': 15 } },
      ],
      [
        'charges only the plan when the grants were spent',
        [pack(1, '2026-08-01', 0)],
        {},
      ],
    ])('%s', async (_case, grants, stamps) => {
      const t = storeWith({ grants, lockFailures: 2 });

      await writeAiUsageRow(usage({}), t.store, () => SETTLED_AT);

      expect(t.plain).toEqual([
        {
          ...usage({}),
          props: {
            ...usage({}).props,
            ...stamps,
            bought_credits_split_failed: true,
          },
        },
      ]);
    });

    it('leaves a row whose grants cannot be read to the sink retry, as main does', async () => {
      const t = storeWith({
        grants: [pack(1, '2026-08-01')],
        grantReadFailures: 2,
      });

      await expect(
        writeAiUsageRow(usage({}), t.store, () => SETTLED_AT)
      ).rejects.toThrow('db down');
      expect(t.plain).toEqual([]);
      expect(t.locked).toEqual([]);
    });
  });
});
