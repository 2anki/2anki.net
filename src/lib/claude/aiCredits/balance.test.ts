import { vi } from 'vitest';
import {
  computeAiCreditBalance,
  purchasedCreditsOnly,
  AiCreditBalanceReaders,
  GrantWindow,
} from './balance';
import { PlanInputs } from './allowance';

const NOW = new Date('2026-05-12T12:00:00.000Z');

function readersFor(
  inputs: PlanInputs | null,
  spendUsd: number,
  grantCredits = 0,
  grantWindow: GrantWindow | null = null
): AiCreditBalanceReaders {
  return {
    getPlanInputs: async () => inputs,
    sumActiveCredits: async () => grantCredits,
    activeGrantWindow: async () => grantWindow,
    userCostSince: async () => spendUsd,
  };
}

const subscriberInputs: PlanInputs = {
  passes: [],
  subscriptions: [
    {
      periodStart: new Date('2026-05-01T00:00:00.000Z'),
      periodEnd: new Date('2026-06-01T00:00:00.000Z'),
      unitAmount: 799,
    },
  ],
  patreon: false,
  ankifyAccess: false,
};

describe('purchasedCreditsOnly', () => {
  const noPlan: PlanInputs = {
    passes: [],
    subscriptions: [],
    patreon: false,
    ankifyAccess: false,
  };
  const window: GrantWindow = {
    windowStart: new Date('2026-05-01T00:00:00.000Z'),
    windowEnd: new Date('2026-08-01T00:00:00.000Z'),
  };

  it('counts only purchased grants, leaving the pooled balance alone', async () => {
    const readers: AiCreditBalanceReaders = {
      ...readersFor(noPlan, 0, 300, window),
      sumActivePurchasedCredits: async () => 250,
    };

    const pooled = await computeAiCreditBalance(1, NOW, readers);
    const purchased = await computeAiCreditBalance(
      1,
      NOW,
      purchasedCreditsOnly(readers)
    );

    expect(pooled?.credits).toBe(300);
    expect(purchased?.credits).toBe(250);
  });

  it.each([
    ['a grant from a source that is not a purchase', async () => 0],
    ['a reader with no purchased sum', undefined],
  ])('reads no bought balance for %s', async (_case, purchased) => {
    const readers: AiCreditBalanceReaders = {
      ...readersFor(noPlan, 0, 250, window),
      ...(purchased == null ? {} : { sumActivePurchasedCredits: purchased }),
    };

    expect(
      await computeAiCreditBalance(1, NOW, purchasedCreditsOnly(readers))
    ).toBeNull();
  });
});

describe('computeAiCreditBalance', () => {
  it('returns null when the user has no allowance', async () => {
    const result = await computeAiCreditBalance(1, NOW, readersFor(null, 0));
    expect(result).toBeNull();
  });

  it('subtracts recorded spend (in cents) from the allowance', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(subscriberInputs, 1.2)
    );
    expect(result?.allowance).toBe(300);
    expect(result?.credits).toBe(180);
    expect(result?.rawCredits).toBeCloseTo(180);
    expect(result?.resets).toBe('period');
  });

  it('reports spend converted to whole credits used', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(subscriberInputs, 1.2)
    );
    expect(result?.spent).toBe(120);
  });

  it('floors reported spend at zero when nothing was spent', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(subscriberInputs, 0)
    );
    expect(result?.spent).toBe(0);
  });

  it('adds unexpired grant credits to the balance', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(subscriberInputs, 1.2, 250)
    );
    expect(result?.credits).toBe(430);
  });

  it('never reports a negative displayed balance', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(subscriberInputs, 9)
    );
    expect(result?.rawCredits).toBeLessThan(0);
    expect(result?.credits).toBe(0);
  });
});

interface RecordedSpend {
  at: Date;
  usd: number;
}

interface HeldPack {
  credits: number;
  boughtAt: Date;
  expiresAt: Date;
}

function ledgerReaders(
  inputs: PlanInputs | null,
  packs: HeldPack[],
  spends: RecordedSpend[]
): AiCreditBalanceReaders {
  const activeAt = (now: Date) =>
    packs.filter((pack) => pack.expiresAt.getTime() > now.getTime());
  return {
    getPlanInputs: async () => inputs,
    sumActiveCredits: async (_userId, now) =>
      activeAt(now).reduce((sum, pack) => sum + pack.credits, 0),
    activeGrantWindow: async (_userId, now) => {
      const active = activeAt(now);
      if (active.length === 0) {
        return null;
      }
      return {
        windowStart: new Date(
          Math.min(...active.map((pack) => pack.boughtAt.getTime()))
        ),
        windowEnd: new Date(
          Math.max(...active.map((pack) => pack.expiresAt.getTime()))
        ),
      };
    },
    userCostSince: async (_userId, since) =>
      spends
        .filter((spend) => spend.at.getTime() >= since.getTime())
        .reduce((sum, spend) => sum + spend.usd, 0),
  };
}

function monthlySubscriber(periodStart: string, periodEnd: string): PlanInputs {
  return {
    passes: [],
    subscriptions: [
      {
        periodStart: new Date(periodStart),
        periodEnd: new Date(periodEnd),
        unitAmount: 799,
      },
    ],
    patreon: false,
    ankifyAccess: false,
  };
}

const packBought = (boughtAt: string, credits = 250): HeldPack => {
  const bought = new Date(boughtAt);
  return {
    credits,
    boughtAt: bought,
    expiresAt: new Date(bought.getTime() + 90 * 24 * 60 * 60 * 1000),
  };
};

const spendOf = (at: string, credits: number): RecordedSpend => ({
  at: new Date(at),
  usd: credits / 100,
});

describe('computeAiCreditBalance for a subscriber holding a pack', () => {
  const juneWindow = monthlySubscriber(
    '2026-06-01T00:00:00.000Z',
    '2026-07-01T00:00:00.000Z'
  );
  const june10 = new Date('2026-06-10T12:00:00.000Z');

  it('keeps pack credits spent before the plan reset spent', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-05-20T00:00:00.000Z', 400)]
      )
    );

    expect(result?.allowance).toBe(300);
    expect(result?.credits).toBe(450);
    expect(result?.spent).toBe(0);
  });

  it('restores only the plan allowance at the reset when both were spent', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [
          spendOf('2026-05-20T00:00:00.000Z', 550),
          spendOf('2026-06-05T00:00:00.000Z', 300),
        ]
      )
    );

    expect(result?.credits).toBe(0);
  });

  it('spends the plan before the pack inside the current window', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-06-05T00:00:00.000Z', 200)]
      )
    );

    expect(result?.credits).toBe(350);
    expect(result?.spent).toBe(200);
  });

  it('charges the pack nothing for a past window the plan covered', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-05-20T00:00:00.000Z', 280)]
      )
    );

    expect(result?.credits).toBe(550);
  });

  it('counts pack spend across every reset in the pack lifetime', async () => {
    const augustWindow = monthlySubscriber(
      '2026-08-01T00:00:00.000Z',
      '2026-09-01T00:00:00.000Z'
    );
    const result = await computeAiCreditBalance(
      1,
      new Date('2026-08-02T00:00:00.000Z'),
      ledgerReaders(
        augustWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [
          spendOf('2026-05-20T00:00:00.000Z', 350),
          spendOf('2026-06-20T00:00:00.000Z', 360),
          spendOf('2026-07-20T00:00:00.000Z', 370),
        ]
      )
    );

    expect(result?.credits).toBe(370);
  });

  it('does not charge the pack for plan spend before it was bought', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-25T00:00:00.000Z')],
        [
          spendOf('2026-05-02T00:00:00.000Z', 300),
          spendOf('2026-05-26T00:00:00.000Z', 50),
        ]
      )
    );

    expect(result?.credits).toBe(500);
  });

  it('draws several packs from one pool across the reset', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [
          packBought('2026-05-10T00:00:00.000Z'),
          packBought('2026-05-21T00:00:00.000Z'),
        ],
        [spendOf('2026-05-25T00:00:00.000Z', 600)]
      )
    );

    expect(result?.credits).toBe(500);
  });

  it('charges no spend from before the earliest active pack to the packs left', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [
          packBought('2026-02-01T00:00:00.000Z'),
          packBought('2026-05-15T00:00:00.000Z'),
        ],
        [
          spendOf('2026-04-20T00:00:00.000Z', 500),
          spendOf('2026-05-20T00:00:00.000Z', 300),
        ]
      )
    );

    expect(result?.credits).toBe(550);
  });

  it('never reads pack credits below zero from earlier overshoot', async () => {
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        juneWindow,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-05-20T00:00:00.000Z', 700)]
      )
    );

    expect(result?.credits).toBe(300);
  });

  it('charges a pass holder the pack for spend before the pass began', async () => {
    const passHolder: PlanInputs = {
      passes: [
        {
          kind: '7d',
          expiresAt: new Date('2026-06-14T00:00:00.000Z'),
        },
      ],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    };
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        passHolder,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-05-20T00:00:00.000Z', 100)]
      )
    );

    expect(result?.allowance).toBe(500);
    expect(result?.credits).toBe(650);
  });

  it('walks an annual plan back by its monthly resets', async () => {
    const annual = monthlySubscriber(
      '2026-01-15T00:00:00.000Z',
      '2027-01-15T00:00:00.000Z'
    );
    const result = await computeAiCreditBalance(
      1,
      new Date('2026-06-20T00:00:00.000Z'),
      ledgerReaders(
        annual,
        [packBought('2026-05-01T00:00:00.000Z')],
        [
          spendOf('2026-05-10T00:00:00.000Z', 320),
          spendOf('2026-05-20T00:00:00.000Z', 330),
        ]
      )
    );

    expect(result?.windowStart).toEqual(new Date('2026-06-15T00:00:00.000Z'));
    expect(result?.credits).toBe(500);
  });

  it('walks a plan with no current period back in 30-day steps', async () => {
    const stale = monthlySubscriber(
      '2026-03-01T00:00:00.000Z',
      '2026-04-01T00:00:00.000Z'
    );
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        stale,
        [packBought('2026-04-20T00:00:00.000Z')],
        [spendOf('2026-05-05T00:00:00.000Z', 400)]
      )
    );

    expect(result?.windowEnd).toBeNull();
    expect(result?.credits).toBe(450);
  });

  it('keeps a comp account on calendar months for earlier pack spend', async () => {
    const comp: PlanInputs = {
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: true,
    };
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        comp,
        [packBought('2026-05-10T00:00:00.000Z')],
        [spendOf('2026-05-20T00:00:00.000Z', 400)]
      )
    );

    expect(result?.credits).toBe(450);
  });
});

describe('computeAiCreditBalance without a pack across a reset', () => {
  const june10 = new Date('2026-06-10T12:00:00.000Z');

  it('reads a plan-only subscriber from the current window alone', async () => {
    const readers = ledgerReaders(
      monthlySubscriber('2026-06-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z'),
      [],
      [
        spendOf('2026-05-20T00:00:00.000Z', 300),
        spendOf('2026-06-05T00:00:00.000Z', 120),
      ]
    );
    const activeGrantWindow = vi.spyOn(readers, 'activeGrantWindow');

    const result = await computeAiCreditBalance(1, june10, readers);

    expect(result).toEqual({
      rawCredits: 180,
      credits: 180,
      spent: 120,
      allowance: 300,
      windowStart: new Date('2026-06-01T00:00:00.000Z'),
      windowEnd: new Date('2026-07-01T00:00:00.000Z'),
      resets: 'period',
    });
    expect(activeGrantWindow).not.toHaveBeenCalled();
  });

  it('reads a pack-only free account from the pack purchase', async () => {
    const noPlan: PlanInputs = {
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    };
    const result = await computeAiCreditBalance(
      1,
      june10,
      ledgerReaders(
        noPlan,
        [packBought('2026-05-10T00:00:00.000Z')],
        [
          spendOf('2026-05-01T00:00:00.000Z', 40),
          spendOf('2026-05-20T00:00:00.000Z', 100),
        ]
      )
    );

    expect(result).toEqual({
      rawCredits: 150,
      credits: 150,
      spent: 100,
      allowance: 0,
      windowStart: new Date('2026-05-10T00:00:00.000Z'),
      windowEnd: new Date('2026-08-08T00:00:00.000Z'),
      resets: 'pass',
    });
  });
});

describe('computeAiCreditBalance with no active plan', () => {
  const lapsedInputs: PlanInputs = {
    passes: [],
    subscriptions: [],
    patreon: false,
    ankifyAccess: false,
  };
  const grantWindow: GrantWindow = {
    windowStart: new Date('2026-04-20T00:00:00.000Z'),
    windowEnd: new Date('2026-07-19T00:00:00.000Z'),
  };

  it('returns null for an unknown user even with a grant sum', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(null, 1, 250, grantWindow)
    );
    expect(result).toBeNull();
  });

  it('returns null when the plan lapsed and no grant is active', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(lapsedInputs, 0, 0, grantWindow)
    );
    expect(result).toBeNull();
  });

  it('returns a grant-only balance when a pack is active without a plan', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(lapsedInputs, 1, 250, grantWindow)
    );
    expect(result).not.toBeNull();
    expect(result?.allowance).toBe(0);
    expect(result?.credits).toBe(150);
    expect(result?.spent).toBe(100);
    expect(result?.windowStart).toEqual(grantWindow.windowStart);
    expect(result?.windowEnd).toEqual(grantWindow.windowEnd);
    expect(result?.resets).toBe('pass');
  });

  it('returns null when a positive grant sum resolves no window', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(lapsedInputs, 0, 250, null)
    );
    expect(result).toBeNull();
  });

  it('counts spend against the grant window start', async () => {
    const userCostSince = vi.fn().mockResolvedValue(0);
    const readers: AiCreditBalanceReaders = {
      getPlanInputs: async () => lapsedInputs,
      sumActiveCredits: async () => 250,
      activeGrantWindow: async () => grantWindow,
      userCostSince,
    };
    await computeAiCreditBalance(7, NOW, readers);
    expect(userCostSince).toHaveBeenCalledWith(7, grantWindow.windowStart);
  });

  it('reads a fully-spent grant as a zero balance, not null', async () => {
    const result = await computeAiCreditBalance(
      1,
      NOW,
      readersFor(lapsedInputs, 2.5, 250, grantWindow)
    );
    expect(result).not.toBeNull();
    expect(result?.credits).toBe(0);
    expect(result?.allowance).toBe(0);
  });
});
