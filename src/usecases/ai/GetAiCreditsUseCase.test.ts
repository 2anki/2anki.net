import { GetAiCreditsUseCase } from './GetAiCreditsUseCase';
import { AiCreditBalanceReaders } from '../../lib/claude/aiCredits/balance';
import { PlanInputs } from '../../lib/claude/aiCredits/allowance';
import {
  resetCreditMarkers,
  takeCreditMarker,
} from '../../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';

const NOW = new Date('2026-05-12T12:00:00.000Z');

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

function unspentGrant(credits: number) {
  return credits > 0
    ? [{ id: 1, expiresAt: new Date('2099-01-01'), creditsLeft: credits }]
    : [];
}

function readers(
  inputs: PlanInputs | null,
  spendUsd = 0,
  grantCredits = 0,
  grantWindow: { windowStart: Date; windowEnd: Date } | null = null,
  purchasedCredits: number = grantCredits
): AiCreditBalanceReaders {
  return {
    getPlanInputs: async () => inputs,
    sumActiveCredits: async () => grantCredits,
    sumActivePurchasedCredits: async () => purchasedCredits,
    activeGrantsLeft: async () => unspentGrant(grantCredits),
    activePurchasedGrantsLeft: async () => unspentGrant(purchasedCredits),
    activeGrantWindow: async () => grantWindow,
    userCostSince: async () => spendUsd,
    userCostSplitSince: async () => ({ costUsd: spendUsd, boughtCredits: 0 }),
  };
}

describe('GetAiCreditsUseCase', () => {
  it('maps a live balance to the typed response with an ISO window end', async () => {
    const useCase = new GetAiCreditsUseCase(readers(subscriberInputs, 1.2));
    const result = await useCase.execute(42, NOW);
    expect(result).toEqual({
      credits: 180,
      used: 120,
      allowance: 300,
      usable: true,
      boughtCredits: null,
      boughtCreditsPayUploads: false,
      windowEnd: '2026-06-01T00:00:00.000Z',
      resets: 'period',
    });
  });

  it('serializes a null window end for a rolling (period-less) subscription', async () => {
    const rollingInputs: PlanInputs = {
      passes: [],
      subscriptions: [
        {
          periodStart: null,
          periodEnd: null,
          unitAmount: 799,
        },
      ],
      patreon: false,
      ankifyAccess: false,
    };
    const useCase = new GetAiCreditsUseCase(readers(rollingInputs));
    const result = await useCase.execute(42, NOW);
    expect(result.windowEnd).toBeNull();
    expect(result.credits).toBe(300);
  });

  it('returns an empty allowance for a user with no plan', async () => {
    const useCase = new GetAiCreditsUseCase(readers(null));
    const result = await useCase.execute(42, NOW);
    expect(result).toEqual({
      credits: 0,
      used: 0,
      allowance: 0,
      usable: false,
      boughtCredits: null,
      boughtCreditsPayUploads: false,
      windowEnd: null,
      resets: 'month',
    });
  });

  describe('a grant-only balance of an account with no plan', () => {
    const lapsedInputs: PlanInputs = {
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    };
    const grantWindow = {
      windowStart: new Date('2026-04-20T00:00:00.000Z'),
      windowEnd: new Date('2026-07-19T00:00:00.000Z'),
    };

    beforeEach(() => resetCreditMarkers());

    it('is not a usable plan, and says bought credits pay for the next upload', async () => {
      const useCase = new GetAiCreditsUseCase(
        readers(lapsedInputs, 1, 250, grantWindow)
      );
      const result = await useCase.execute(42, NOW);
      expect(result).toEqual({
        credits: 150,
        used: 100,
        allowance: 0,
        usable: false,
        boughtCredits: 'ready',
        boughtCreditsPayUploads: true,
        windowEnd: '2026-07-19T00:00:00.000Z',
        resets: 'pass',
      });
    });

    it('says they do not pay once fewer credits than one hold are left', async () => {
      const useCase = new GetAiCreditsUseCase(
        readers(lapsedInputs, 2.01, 250, grantWindow)
      );
      const result = await useCase.execute(42, NOW);
      expect(result.credits).toBe(49);
      expect(result.boughtCredits).toBe('tooFew');
      expect(result.boughtCreditsPayUploads).toBe(false);
    });

    it('says they do not pay while another conversion of the account holds the marker', async () => {
      takeCreditMarker(42, NOW.getTime());
      const useCase = new GetAiCreditsUseCase(
        readers(lapsedInputs, 0, 250, grantWindow)
      );
      const result = await useCase.execute(42, NOW);
      expect(result.boughtCredits).toBe('converting');
      expect(result.boughtCreditsPayUploads).toBe(false);
    });

    it('counts only purchased grants, so a grant from any other source does not pay for uploads', async () => {
      const useCase = new GetAiCreditsUseCase(
        readers(lapsedInputs, 0, 250, grantWindow, 0)
      );
      const result = await useCase.execute(42, NOW);
      expect(result.credits).toBe(250);
      expect(result.boughtCredits).toBeNull();
      expect(result.boughtCreditsPayUploads).toBe(false);
    });

    it('says they do not pay for a paying account, whose plan pays instead', async () => {
      const useCase = new GetAiCreditsUseCase(
        readers(lapsedInputs, 0, 250, grantWindow)
      );
      const result = await useCase.execute(42, NOW, { paying: true });
      expect(result.boughtCredits).toBeNull();
      expect(result.boughtCreditsPayUploads).toBe(false);
    });
  });

  it('says bought credits do not pay uploads for an Ankify comp without a subscription', async () => {
    const comp: PlanInputs = {
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: true,
    };
    const useCase = new GetAiCreditsUseCase(readers(comp, 0, 250));
    const result = await useCase.execute(42, NOW);
    expect(result.allowance).toBe(300);
    expect(result.boughtCreditsPayUploads).toBe(false);
  });
});
