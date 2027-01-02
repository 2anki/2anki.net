import { vi } from 'vitest';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../../data_layer/createAiCreditReaders', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import type { IEventsRepository } from '../../../data_layer/EventsRepository';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
} from '../../../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../../../test/fakes/aiProviderChoices';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import {
  FREE_PHOTO_QUOTA_PER_MONTH,
  PhotoToFlashcardsUseCase,
  type PhotoTermsReader,
} from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const USER = 46;
const outboundRequests: unknown[] = [];

function eventsAtTheFreeLimit() {
  const counted: string[] = [];
  const events = {
    countByNameForUser: async (name: string) => {
      counted.push(name);
      return FREE_PHOTO_QUOTA_PER_MONTH;
    },
  } as unknown as IEventsRepository;
  return { events, counted };
}

function throwawayAccount() {
  const reads: string[] = [];
  const accounts: PhotoTermsReader = {
    isThrowawayAddress: async () => {
      reads.push('throwaway_address');
      return true;
    },
    boughtCreditsCover: async () => {
      reads.push('bought_credits');
      return false;
    },
  };
  return { accounts, reads };
}

function freePhoto() {
  return {
    imageBase64: Buffer.from('fake photo bytes').toString('base64'),
    mediaType: 'image/png' as const,
    deckName: 'Photo',
    owner: String(USER),
    isPaying: false,
    imageDimensions: { width: 200, height: 200 },
  };
}

describe('photo to deck for a free account over the monthly photo limit', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-free-over-limit';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        outboundRequests.push(input);
        throw new Error('no network in this test');
      })
    );
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    outboundRequests.length = 0;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('refuses a provider that is not offered before the limit, with no read, hold or request', async () => {
    storedAiProviderChoices.set(USER, 'openai');
    const { events, counted } = eventsAtTheFreeLimit();
    const { accounts, reads } = throwawayAccount();

    await expect(
      new PhotoToFlashcardsUseCase(events, accounts).generateCards(freePhoto())
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(counted).toEqual([]);
    expect(reads).toEqual([]);
    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(outboundRequests).toEqual([]);
  });

  it('refuses an over-limit photo with OpenAI offered, with no OpenAI request', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-free-over-limit');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: (key: string) =>
          Promise.resolve(key === 'ai_provider_openai' ? true : null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'openai');
    const { events } = eventsAtTheFreeLimit();

    try {
      await expect(
        new PhotoToFlashcardsUseCase(events).generateCards(freePhoto())
      ).rejects.toMatchObject({
        status: 429,
        limit: FREE_PHOTO_QUOTA_PER_MONTH,
      });
    } finally {
      __resetFeatureFlagModuleForTests();
      vi.unstubAllEnvs();
    }

    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(reservedCreditsFor(USER)).toBe(0);
    expect(outboundRequests).toEqual([]);
  });

  it('gives the monthly limit to a free account that picked Anthropic, with no request', async () => {
    storedAiProviderChoices.set(USER, 'anthropic');
    const { events } = eventsAtTheFreeLimit();

    await expect(
      new PhotoToFlashcardsUseCase(events).generateCards(freePhoto())
    ).rejects.toMatchObject({ status: 429, limit: FREE_PHOTO_QUOTA_PER_MONTH });

    expect(aiBudgetEdge.balanceReads).toBe(0);
    expect(outboundRequests).toEqual([]);
  });
});
