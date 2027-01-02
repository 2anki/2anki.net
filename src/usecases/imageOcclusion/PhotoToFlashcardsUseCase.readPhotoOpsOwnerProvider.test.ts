import { vi } from 'vitest';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import { BUILT_CARD_MODEL_PROVIDERS } from '../../lib/claude/providers/builtCardModelProviders';
import type { CardModelProviderId } from '../../lib/claude/providers/CardModelProvider';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../../lib/ops/opsOwner';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
  unconfirmedAccounts,
} from '../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../test/fakes/builtCardModelProviders';
import { captureProviderRequests } from '../../test/fakes/providerRequests';
import { PhotoToFlashcardsUseCase } from './PhotoToFlashcardsUseCase';

const USER = 61;
const NO_CARDS = '[]';
const PHOTO_READ = JSON.stringify({
  seen: 'A diagram of a leaf.',
  extractedText: 'Leaf',
  nothingToStudy: true,
  options: [],
});

const photo = {
  imageBase64: Buffer.from('fake photo bytes').toString('base64'),
  mediaType: 'image/png' as const,
  deckName: 'Photo',
  owner: String(USER),
  consentedProvider: 'openai' as const,
  isPaying: true,
  imageDimensions: { width: 200, height: 200 },
};

const photoAgreedToAnthropic = { ...photo, consentedProvider: null };

const photoCalls: CardModelProviderId[] = [];

function answerPhotosWith(
  id: CardModelProviderId,
  answer: (call: number) => string
): void {
  const build = BUILT_CARD_MODEL_PROVIDERS.get(id)!;
  BUILT_CARD_MODEL_PROVIDERS.set(id, (anthropic) => ({
    ...build(anthropic),
    readPhoto: async () => {
      photoCalls.push(id);
      return {
        text: answer(photoCalls.length),
        stop: 'end',
        providerStopReason: null,
        model: undefined,
        usage: null,
      };
    },
  }));
}

beforeEach(() => {
  resetAiBudgetEdge();
  photoCalls.length = 0;
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  onlyBuiltProviders('anthropic', 'openai');
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('reading a photo for its options on a built provider whose flag is off', () => {
  it('asks that provider and never Anthropic for the ops owner', async () => {
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    storedAiProviderChoices.set(USER, 'openai');
    for (const id of ['anthropic', 'openai'] as const) {
      answerPhotosWith(id, (call) => (call === 1 ? NO_CARDS : PHOTO_READ));
    }

    const outcome = await new PhotoToFlashcardsUseCase().executeOrOfferChoices(
      photo
    );

    expect(outcome).toMatchObject({
      kind: 'needs_choice',
      choices: { seen: 'A diagram of a leaf.' },
    });
    expect(photoCalls).toEqual(['openai', 'openai']);
    expect(fakeProviderCalls).toEqual([]);
  });

  it('refuses the read for any other account that picks it after the first call', async () => {
    storedAccountEmails.set(USER, 'learner@example.com');
    answerPhotosWith('openai', () => PHOTO_READ);
    answerPhotosWith('anthropic', () => {
      storedAiProviderChoices.set(USER, 'openai');
      return NO_CARDS;
    });

    await expect(
      new PhotoToFlashcardsUseCase().executeOrOfferChoices(
        photoAgreedToAnthropic
      )
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(photoCalls).toEqual(['anthropic']);
  });

  it('refuses the read for the ops owner address while it is unconfirmed that picks it after the first call', async () => {
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    unconfirmedAccounts.add(USER);
    answerPhotosWith('openai', () => PHOTO_READ);
    answerPhotosWith('anthropic', () => {
      storedAiProviderChoices.set(USER, 'openai');
      return NO_CARDS;
    });

    await expect(
      new PhotoToFlashcardsUseCase().executeOrOfferChoices(
        photoAgreedToAnthropic
      )
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);

    expect(photoCalls).toEqual(['anthropic']);
  });

  it('asks OpenAI itself for the cards and the options, never Anthropic, for the ops owner', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    storedAiProviderChoices.set(USER, 'openai');
    const requests = captureProviderRequests(
      { text: NO_CARDS },
      { text: PHOTO_READ }
    );

    const outcome = await new PhotoToFlashcardsUseCase().executeOrOfferChoices(
      photo
    );

    expect(outcome).toMatchObject({
      kind: 'needs_choice',
      choices: { seen: 'A diagram of a leaf.' },
    });
    expect(requests.openai.requests).toHaveLength(2);
    expect(requests.elsewhere).toEqual([]);
  });
});
