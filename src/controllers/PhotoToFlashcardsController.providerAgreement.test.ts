import { vi, type Mock } from 'vitest';
import type express from 'express';

import * as nodeFs from 'node:fs';
import * as nodeChildProcess from 'node:child_process';

vi.mock('node:fs');
vi.mock('node:child_process');

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../services/events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { PhotoToFlashcardsController } from './PhotoToFlashcardsController';
import {
  FREE_UNREAD_PHOTOS_PER_MONTH,
  PhotoToFlashcardsUseCase,
} from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { FreePhotoReadAllowance } from '../usecases/imageOcclusion/FreePhotoReadAllowance';
import type { IEventsRepository } from '../data_layer/EventsRepository';
import { BUILT_CARD_MODEL_PROVIDERS } from '../lib/claude/providers/builtCardModelProviders';
import type { CardModelProviderId } from '../lib/claude/providers/CardModelProvider';
import {
  AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
  AiProviderConsentRequiredError,
} from '../lib/claude/providers/AiProviderConsentRequiredError';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../lib/ops/opsOwner';
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  storedAiProviderChoices,
} from '../test/fakes/aiProviderChoices';
import {
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../test/fakes/builtCardModelProviders';

const mockFs = vi.mocked(nodeFs);
const mockChild = vi.mocked(nodeChildProcess);

const USER = 64;
const CARDS = JSON.stringify([
  { deck: 'Leaf', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);
const NO_CARDS = '[]';
const PHOTO_READ = JSON.stringify({
  seen: 'A diagram of a leaf.',
  extractedText: 'Leaf',
  nothingToStudy: false,
  suggestedOptionId: 'terms',
  options: [
    {
      id: 'terms',
      title: 'Terms',
      description: 'One card per term.',
      estimatedCards: 2,
      sampleCard: { front: 'Leaf', back: 'Makes sugar' },
    },
  ],
});

const BODY = {
  imageBase64: Buffer.from('fake photo bytes').toString('base64'),
  mediaType: 'image/png',
  deckName: 'Photo',
  width: 200,
  height: 200,
};

const AGREED_AT = new Date('2026-12-20T10:00:00Z');
const PAYING = { owner: String(USER), subscriber: true };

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

function eventsStub(): IEventsRepository {
  return {
    insertEvents: vi.fn().mockResolvedValue(undefined),
    countByName: vi.fn().mockResolvedValue(0),
    countDistinctUsers: vi.fn().mockResolvedValue(0),
    countByNameForUser: vi.fn().mockResolvedValue(0),
    lastEventAt: vi.fn().mockResolvedValue(null),
    groupPaywallShownByVariantAndSurface: vi.fn().mockResolvedValue([]),
    groupPaywallClicksByVariant: vi.fn().mockResolvedValue([]),
    groupUploadFunnel: vi.fn().mockResolvedValue([]),
    groupUploadFunnelByOrigin: vi.fn().mockResolvedValue([]),
    groupConversionFailedByReason: vi
      .fn()
      .mockResolvedValue({ paywall: 0, empty: 0, technical: 0 }),
  };
}

function stubDeckBuilder() {
  (mockFs.mkdirSync as Mock).mockImplementation(() => undefined);
  (mockFs.existsSync as Mock).mockReturnValue(false);
  (mockFs.writeFileSync as Mock).mockImplementation(() => undefined);
  (mockFs.rmSync as Mock).mockImplementation(() => undefined);
  (mockFs.createReadStream as Mock).mockImplementation(() => {
    const stream = { on: vi.fn(() => stream), pipe: vi.fn() };
    return stream;
  });
  (mockChild.spawn as Mock).mockImplementation(() => {
    const stdoutHandlers: ((chunk: string) => void)[] = [];
    return {
      stdout: {
        on: vi.fn((_e: string, cb: (chunk: string) => void) =>
          stdoutHandlers.push(cb)
        ),
      },
      stderr: { on: vi.fn() },
      on: vi.fn((event: string, cb: (arg: unknown) => void) => {
        if (event === 'close') {
          setTimeout(() => {
            stdoutHandlers.forEach((h) => h('/tmp/out.apkg'));
            cb(0);
          }, 0);
        }
      }),
    };
  });
}

function makeRes(locals: Record<string, unknown>) {
  const res = {
    locals,
    statusCode: 200,
    body: undefined as unknown,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
    setHeader: vi.fn(),
  };
  return res;
}

async function post(
  body: Record<string, unknown>,
  locals: Record<string, unknown>,
  freeReads = new FreePhotoReadAllowance(5)
) {
  const controller = new PhotoToFlashcardsController(
    new PhotoToFlashcardsUseCase(
      eventsStub(),
      undefined,
      freeReads,
      new FreePhotoReadAllowance(FREE_UNREAD_PHOTOS_PER_MONTH)
    )
  );
  const res = makeRes(locals);
  await controller.create(
    { body } as express.Request,
    res as unknown as express.Response
  );
  return res;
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
  storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
  storedAiProviderChoices.delete(USER);
  stubDeckBuilder();
});

afterEach(() => {
  restoreBuiltProviders();
  storedAiProviderChoices.delete(USER);
  storedAccountEmails.delete(USER);
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('photo to deck for an account on another AI company', () => {
  it.each(['web', 'ios', 'macos'])(
    'refuses a photo from %s with consent_required before any model call or credit read when the person has not agreed',
    async (source) => {
      storedAiProviderChoices.set(USER, 'openai');
      answerPhotosWith('openai', () => CARDS);

      const refused = post(
        { ...BODY, source },
        { ...PAYING, ai_provider: 'openai', chat_consent_at: null }
      );

      await expect(refused).rejects.toBeInstanceOf(
        AiProviderConsentRequiredError
      );
      await expect(refused).rejects.toMatchObject({
        status: 409,
        code: 'consent_required',
        message: AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
      });
      expect(photoCalls).toEqual([]);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it('sends the photo to that company once the person has agreed to it', async () => {
    storedAiProviderChoices.set(USER, 'openai');
    answerPhotosWith('openai', () => CARDS);

    const res = await post(
      { ...BODY, source: 'web' },
      { ...PAYING, ai_provider: 'openai', chat_consent_at: AGREED_AT }
    );

    expect(res.statusCode).toBe(200);
    expect(photoCalls).toEqual(['openai']);
  });

  it('refuses the options read when the account moves to a company it has not agreed to after the first call, and gives the free read back', async () => {
    const freeReads = new FreePhotoReadAllowance(1);
    answerPhotosWith('openai', () => PHOTO_READ);
    answerPhotosWith('anthropic', () => {
      storedAiProviderChoices.set(USER, 'openai');
      return NO_CARDS;
    });
    const anthropicAgreed = { owner: String(USER), chat_consent_at: null };

    await expect(
      post({ ...BODY, source: 'web', clarify: '1' }, anthropicAgreed, freeReads)
    ).rejects.toBeInstanceOf(AiProviderConsentRequiredError);
    expect(photoCalls).toEqual(['anthropic']);

    storedAiProviderChoices.delete(USER);
    answerPhotosWith('anthropic', (call) =>
      call === 2 ? NO_CARDS : PHOTO_READ
    );
    const retry = await post(
      { ...BODY, source: 'web', clarify: '1' },
      anthropicAgreed,
      freeReads
    );

    expect(retry.body).toMatchObject({ status: 'needs_choice' });
  });
});

describe('photo to deck for an account on Anthropic', () => {
  it.each([
    { stored: null, locals: { ...PAYING } },
    { stored: 'anthropic', locals: { ...PAYING } },
    {
      stored: 'anthropic',
      locals: { ...PAYING, ai_provider: 'anthropic', chat_consent_at: null },
    },
    { stored: null, locals: { owner: String(USER) } },
    {
      stored: 'anthropic',
      locals: {
        owner: String(USER),
        ai_provider: 'anthropic',
        chat_consent_at: AGREED_AT,
      },
    },
  ])(
    'sends the photo to Anthropic with no agreement asked when $stored is stored ($locals)',
    async ({ stored, locals }) => {
      if (stored != null) storedAiProviderChoices.set(USER, stored);
      answerPhotosWith('anthropic', () => CARDS);

      for (const source of ['web', 'ios', 'macos']) {
        const res = await post({ ...BODY, source }, locals);
        expect(res.statusCode).toBe(200);
      }

      expect(photoCalls).toEqual(['anthropic', 'anthropic', 'anthropic']);
    }
  );
});
