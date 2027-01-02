import { vi, type Mock } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { Request, Response } from 'express';
import knex, { type Knex } from 'knex';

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

import ChatController from './ChatController';
import ChatConsentController from './ChatConsentController';
import TagCardsController from './TagCardsController';
import { ChatUseCase } from '../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../usecases/chat/TagCardsUseCase';
import { createSetChatConsentUseCase } from '../usecases/chat/SetChatConsentUseCase';
import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../data_layer/ConversationsRepository';
import { applyUserLocals } from '../routes/middleware/configureUserLocal';
import { AiProviderUnavailableError } from '../lib/claude/providers/AiProviderUnavailableError';
import { storedAiProviderChoices } from '../test/fakes/aiProviderChoices';
import { aiBudgetEdge, resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';

const USER = 61;
const unusedAnthropic = {} as Anthropic;
const authService = {
  getSubscriptionState: async () => ({
    isSubscriber: true,
    subscriptionInfo: null,
  }),
} as never;

function buildRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    sendStatus: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    locals: { owner: USER },
  } as unknown as Response;
}

function writtenEvents(res: Response): Array<{ event: string; data: unknown }> {
  const calls = (res.write as Mock).mock.calls as Array<[string]>;
  return calls.map(([raw]) => {
    const eventMatch = /^event: (.+)$/m.exec(raw);
    const dataMatch = /^data: (.+)$/m.exec(raw);
    return {
      event: eventMatch?.[1] ?? '',
      data: dataMatch != null ? JSON.parse(dataMatch[1]) : null,
    };
  });
}

describe('an account that stored OpenAI and consented for it while the OpenAI flag is off', () => {
  let database: Knex;
  const fetchSpy = vi.fn(() =>
    Promise.resolve(new Response('{}', { status: 500 }))
  );

  async function consentedLocals(): Promise<Response> {
    const consentRes = buildRes();
    await new ChatConsentController(
      createSetChatConsentUseCase(database)
    ).recordConsent(
      { body: { provider: 'openai' } } as unknown as Request,
      consentRes
    );
    const row = await database('users').where({ id: USER }).first();
    const res = buildRes();
    await applyUserLocals(
      res,
      {
        ...row,
        owner: USER,
        email: 'learner@example.com',
        patreon: false,
      } as never,
      authService,
      {} as never
    );
    return res;
  }

  beforeAll(() => {
    vi.stubGlobal('fetch', fetchSpy);
  });

  beforeEach(async () => {
    resetAiBudgetEdge();
    fetchSpy.mockClear();
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-flag-off');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-openai-flag-off');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    storedAiProviderChoices.set(USER, 'openai');
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('users', (t) => {
      t.increments('id').primary();
      t.timestamp('chat_consent_at').nullable();
      t.text('chat_consent_provider').nullable();
      t.text('ai_provider').nullable();
    });
    await database('users').insert({ id: USER, ai_provider: 'openai' });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    await database.destroy();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('holds the OpenAI consent in the request locals', async () => {
    const res = await consentedLocals();

    expect(res.locals.chat_consent_at).not.toBeNull();
    expect(res.locals.ai_provider).toBe('openai');
  });

  it('answers a chat message with the provider refusal and calls no model', async () => {
    const res = await consentedLocals();
    const controller = new ChatController(
      new ChatUseCase(
        new InMemoryChatMessagesRepository(),
        new InMemoryConversationsRepository(),
        unusedAnthropic
      )
    );

    await controller.sendMessage(
      { body: { content: 'Make cards about leaves' }, files: [] } as never,
      res
    );

    expect(writtenEvents(res)).toContainEqual({
      event: 'error',
      data: expect.objectContaining({ type: 'ai_provider_unavailable' }),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
  });

  it('refuses tagging with the provider refusal and calls no model', async () => {
    const res = await consentedLocals();
    const controller = new TagCardsController(
      new TagCardsUseCase(unusedAnthropic, new InMemoryChatMessagesRepository())
    );

    await expect(
      controller.tag(
        {
          body: { cards: [{ front: 'What does a leaf make?', back: 'Sugar' }] },
        } as Request,
        res
      )
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(0);
  });
});
