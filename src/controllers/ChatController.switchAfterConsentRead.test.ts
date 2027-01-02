import { vi } from 'vitest';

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

import type Anthropic from '@anthropic-ai/sdk';
import type { Request, Response } from 'express';

import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../data_layer/ConversationsRepository';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { applyUserLocals } from '../routes/middleware/configureUserLocal';
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../test/fakes/builtCardModelProviders';
import type { CardModelProviderId } from '../lib/claude/providers/CardModelProvider';
import { ChatUseCase } from '../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../usecases/chat/TagCardsUseCase';
import ChatController from './ChatController';
import TagCardsController from './TagCardsController';

const USER = 61;
const noAnthropic = {} as Anthropic;
const authService = {
  getSubscriptionState: () =>
    Promise.resolve({ isSubscriber: true, subscriptionInfo: null }),
} as never;

interface AccountRow {
  consentedTo: CardModelProviderId | null;
  chosen: CardModelProviderId;
}

async function responseAfterConsentRead({ consentedTo, chosen }: AccountRow) {
  const written: string[] = [];
  const res = {
    locals: {},
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: (chunk: string) => written.push(chunk),
    end: vi.fn(),
  } as unknown as Response;
  await applyUserLocals(
    res,
    {
      owner: USER,
      email: 'learner@example.com',
      patreon: false,
      chat_consent_at:
        consentedTo == null ? null : new Date('2026-12-01T10:00:00Z'),
      chat_consent_provider: consentedTo,
      ai_provider: chosen,
    } as never,
    authService,
    {} as never
  );
  return { res, written };
}

async function chatWithOneAnsweredTurn() {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const conversationId = await conversationsRepo.create({
    userId: USER,
    title: 'Leaves',
  });
  for (const role of ['user', 'assistant'] as const) {
    await messagesRepo.insert({
      userId: USER,
      conversationId,
      role,
      content: 'Make cards about leaves',
    });
  }
  const controller = new ChatController(
    new ChatUseCase(messagesRepo, conversationsRepo, noAnthropic)
  );
  return { controller, messagesRepo, conversationId };
}

const consentRequired = ['event: error\ndata: {"type":"consent_required"}\n\n'];

beforeEach(() => {
  resetAiBudgetEdge();
  for (const method of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) =>
        Promise.resolve(
          [
            'ai_provider_openai',
            'ai_provider_gemini',
            'ai_provider_mistral',
          ].includes(key)
            ? true
            : null
        ),
      set: () => Promise.resolve(null),
    },
  });
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  vi.stubEnv('GEMINI_API_KEY', 'test-gemini');
  vi.stubEnv('MISTRAL_API_KEY', 'test-mistral');
  onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a change of AI company after the chat consent was read', () => {
  it.each([
    ['anthropic', 'openai'],
    ['openai', 'anthropic'],
    ['anthropic', 'gemini'],
    ['gemini', 'anthropic'],
    ['openai', 'gemini'],
    ['gemini', 'openai'],
    ['anthropic', 'mistral'],
    ['mistral', 'anthropic'],
    ['openai', 'mistral'],
    ['mistral', 'openai'],
    ['gemini', 'mistral'],
    ['mistral', 'gemini'],
  ] as const)(
    'sends no new message when consent is for %s and the account is now on %s',
    async (agreed, now) => {
      const { controller, messagesRepo } = await chatWithOneAnsweredTurn();
      const { res, written } = await responseAfterConsentRead({
        consentedTo: agreed,
        chosen: agreed,
      });
      storedAiProviderChoices.set(USER, now);

      await controller.sendMessage(
        { body: { content: 'More cards please' } } as Request,
        res
      );

      expect(fakeProviderCalls).toEqual([]);
      expect(written).toEqual(consentRequired);
      expect(messagesRepo.getAll()).toHaveLength(2);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it.each([
    ['anthropic', 'openai'],
    ['openai', 'anthropic'],
    ['anthropic', 'gemini'],
    ['gemini', 'anthropic'],
    ['openai', 'gemini'],
    ['gemini', 'openai'],
    ['anthropic', 'mistral'],
    ['mistral', 'anthropic'],
    ['openai', 'mistral'],
    ['mistral', 'openai'],
    ['gemini', 'mistral'],
    ['mistral', 'gemini'],
  ] as const)(
    'regenerates nothing when consent is for %s and the account is now on %s',
    async (agreed, now) => {
      const { controller, messagesRepo, conversationId } =
        await chatWithOneAnsweredTurn();
      const { res, written } = await responseAfterConsentRead({
        consentedTo: agreed,
        chosen: agreed,
      });
      storedAiProviderChoices.set(USER, now);

      await controller.regenerateMessage(
        {
          params: { id: String(conversationId) },
          body: {},
        } as unknown as Request,
        res
      );

      expect(fakeProviderCalls).toEqual([]);
      expect(written).toEqual(consentRequired);
      expect(messagesRepo.getAll()).toHaveLength(2);
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it.each(['openai', 'gemini', 'mistral'] as const)(
    'still sends a message to %s when nothing changed since the consent was read',
    async (provider) => {
      const { controller } = await chatWithOneAnsweredTurn();
      const { res } = await responseAfterConsentRead({
        consentedTo: provider,
        chosen: provider,
      });
      storedAiProviderChoices.set(USER, provider);

      await controller.sendMessage(
        { body: { content: 'More cards please' } } as Request,
        res
      );

      expect([...new Set(fakeProviderCalls)]).toEqual([`${provider}.chatTurn`]);
    }
  );

  function tagRequest() {
    return {
      controller: new TagCardsController(new TagCardsUseCase(noAnthropic)),
      req: { body: { cards: [{ front: 'q', back: 'a' }] } } as Request,
    };
  }

  it.each([
    ['anthropic', 'openai'],
    ['openai', 'anthropic'],
    ['anthropic', 'gemini'],
    ['gemini', 'anthropic'],
    ['openai', 'gemini'],
    ['gemini', 'openai'],
    ['anthropic', 'mistral'],
    ['mistral', 'anthropic'],
    ['openai', 'mistral'],
    ['mistral', 'openai'],
    ['gemini', 'mistral'],
    ['mistral', 'gemini'],
  ] as const)(
    'sends no cards for tagging when consent is for %s and the account is now on %s',
    async (agreed, now) => {
      const { controller, req } = tagRequest();
      const { res } = await responseAfterConsentRead({
        consentedTo: agreed,
        chosen: agreed,
      });
      storedAiProviderChoices.set(USER, now);

      await controller.tag(req, res);

      expect(fakeProviderCalls).toEqual([]);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ error: 'consent_required' });
      expect(aiBudgetEdge.balanceReads).toBe(0);
    }
  );

  it.each([
    ['without any consent', null],
    ['when the recorded consent is for OpenAI', 'openai'],
    ['when the recorded consent is for Gemini', 'gemini'],
    ['when the recorded consent is for Mistral', 'mistral'],
  ] as const)(
    'still tags cards with Anthropic %s',
    async (_label, consentedTo) => {
      const { controller, req } = tagRequest();
      const { res } = await responseAfterConsentRead({
        consentedTo,
        chosen: 'anthropic',
      });
      storedAiProviderChoices.set(USER, 'anthropic');

      await Promise.allSettled([controller.tag(req, res)]);

      expect(fakeProviderCalls).toEqual(['anthropic.suggestTags']);
    }
  );
});
