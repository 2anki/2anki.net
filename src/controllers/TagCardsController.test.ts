import { vi } from 'vitest';
import type { Request, Response } from 'express';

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

import TagCardsController from './TagCardsController';
import { TagCardsUseCase } from '../usecases/chat/TagCardsUseCase';
import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { fakeAnthropicReplying } from '../test/fakes/anthropicClient';
import { applyUserLocals } from '../routes/middleware/configureUserLocal';
import {
  AiCreditsExhaustedError,
  resetAiSpendClaims,
} from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { AiProviderUnavailableError } from '../lib/claude/providers/AiProviderUnavailableError';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

const CONSENTED_AT = new Date('2026-12-01T10:00:00Z');

function makeRes(locals: Record<string, unknown>) {
  const res = {
    locals,
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res as unknown as Response & {
    statusCode: number;
    body: unknown;
  };
}

describe('TagCardsController', () => {
  it('returns tags without any monthly cap on message history', async () => {
    const { client: anthropic } = fakeAnthropicReplying('[["geography"]]');
    const repo = new InMemoryChatMessagesRepository();
    for (let i = 0; i < 50; i++) {
      await repo.insert({
        userId: 7,
        conversationId: null,
        role: 'user',
        content: `msg ${i}`,
      });
    }
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, repo)
    );

    const req = { body: { cards: [{ front: 'q', back: 'a' }] } } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await controller.tag(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ tags: [['geography']] });
    expect(aiBudgetEdge.balanceReads).toBe(1);
  });

  it('refuses a user with no credits left before Claude is called', async () => {
    const { client: anthropic, create } = fakeAnthropicReplying('[["x"]]');
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, new InMemoryChatMessagesRepository())
    );
    spendEveryCredit();

    const req = { body: { cards: [{ front: 'q', back: 'a' }] } } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await expect(controller.tag(req, res)).rejects.toBeInstanceOf(
      AiCreditsExhaustedError
    );
    expect(create).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(1);
    expect(res.statusCode).toBe(0);
  });

  describe('chat consent', () => {
    const authService = {
      getSubscriptionState: async () => ({
        isSubscriber: true,
        subscriptionInfo: null,
      }),
    } as never;
    const openaiFetch = vi.fn(() =>
      Promise.resolve(new Response('{}', { status: 500 }))
    );
    const openaiFlag = { enabled: true };

    beforeEach(() => {
      openaiFetch.mockClear();
      openaiFlag.enabled = true;
      vi.stubGlobal('fetch', openaiFetch);
      vi.stubEnv('OPENAI_API_KEY', 'sk-test-tag-consent');
      __setFeatureFlagDependencies({
        repository: {
          getAll: () => Promise.resolve([]),
          get: (key: string) =>
            Promise.resolve(
              key === 'ai_provider_openai' && openaiFlag.enabled ? true : null
            ),
          set: () => Promise.resolve(null),
        },
      });
    });

    afterEach(() => {
      __resetFeatureFlagModuleForTests();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    async function localsFor(
      consentAt: Date | null,
      chatConsentProvider: string | null,
      aiProvider: string | null
    ) {
      if (aiProvider != null) storedAiProviderChoices.set(7, aiProvider);
      const res = makeRes({});
      await applyUserLocals(
        res,
        {
          owner: 7,
          email: 'learner@example.com',
          patreon: false,
          chat_consent_at: consentAt,
          chat_consent_provider: chatConsentProvider,
          ai_provider: aiProvider,
        } as never,
        authService,
        {} as never
      );
      return res;
    }

    function tagWith(reply: string) {
      const { client: anthropic, create } = fakeAnthropicReplying(reply);
      const controller = new TagCardsController(
        new TagCardsUseCase(anthropic, new InMemoryChatMessagesRepository())
      );
      const req = {
        body: { cards: [{ front: 'q', back: 'a' }] },
      } as Request;
      return { controller, req, create };
    }

    it.each([
      ['an Anthropic consent with OpenAI chosen', CONSENTED_AT, 'anthropic'],
      ['no consent with OpenAI chosen', null, null],
    ])(
      'refuses %s before any model is called',
      async (_label, consentAt, chatConsentProvider) => {
        const { controller, req, create } = tagWith('[["x"]]');
        const res = await localsFor(consentAt, chatConsentProvider, 'openai');

        await controller.tag(req, res);

        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ error: 'consent_required' });
        expect(create).not.toHaveBeenCalled();
        expect(openaiFetch).not.toHaveBeenCalled();
        expect(aiBudgetEdge.balanceReads).toBe(0);
      }
    );

    it('refuses with the provider refusal, not a consent prompt, when the chosen provider is not offered and no consent is held', async () => {
      openaiFlag.enabled = false;
      const { controller, req, create } = tagWith('[["x"]]');
      const res = await localsFor(null, null, 'openai');

      await expect(controller.tag(req, res)).rejects.toBeInstanceOf(
        AiProviderUnavailableError
      );
      expect(res.statusCode).toBe(0);
      expect(create).not.toHaveBeenCalled();
      expect(openaiFetch).not.toHaveBeenCalled();
      expect(aiBudgetEdge.balanceReads).toBe(0);
    });

    it.each([
      [
        'an Anthropic consent with Anthropic chosen',
        CONSENTED_AT,
        'anthropic',
        'anthropic',
      ],
      ['no consent and no choice, as the app deck list tags', null, null, null],
      ['no consent with Anthropic chosen', null, null, 'anthropic'],
    ])(
      'tags for %s',
      async (_label, consentAt, chatConsentProvider, aiProvider) => {
        const { controller, req } = tagWith('[["x"]]');
        const res = await localsFor(consentAt, chatConsentProvider, aiProvider);

        await controller.tag(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ tags: [['x']] });
      }
    );
  });

  it('rejects a request with no cards array', async () => {
    const { client: anthropic } = fakeAnthropicReplying('[]');
    const controller = new TagCardsController(
      new TagCardsUseCase(anthropic, new InMemoryChatMessagesRepository())
    );

    const req = { body: {} } as Request;
    const res = makeRes({ owner: 7, patreon: false, subscriber: true });

    await controller.tag(req, res);

    expect(res.statusCode).toBe(400);
  });
});
