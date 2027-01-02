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

import type Anthropic from '@anthropic-ai/sdk';

import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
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
import { ChatUseCase } from './ChatUseCase';

const USER = 61;

async function answeredConversation() {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const conversationId = await conversationsRepo.create({
    userId: USER,
    title: 'Leaves',
  });
  await messagesRepo.insert({
    userId: USER,
    conversationId,
    role: 'user',
    content: 'Make cards about leaves',
  });
  await messagesRepo.insert({
    userId: USER,
    conversationId,
    role: 'assistant',
    content: 'Old reply',
  });
  const useCase = new ChatUseCase(
    messagesRepo,
    conversationsRepo,
    {} as Anthropic
  );
  return () =>
    useCase.regenerate({
      user: { owner: USER },
      consentedProvider: 'openai',
      conversationId,
    });
}

beforeEach(() => {
  resetAiBudgetEdge();
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
  onlyBuiltProviders('anthropic', 'openai');
  storedAiProviderChoices.set(USER, 'openai');
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('regenerating a chat reply on a built provider whose flag is off', () => {
  it('asks that provider and never Anthropic for the ops owner', async () => {
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    const regenerate = await answeredConversation();

    await Promise.allSettled([regenerate()]);

    expect([...new Set(fakeProviderCalls)]).toEqual(['openai.chatTurn']);
  });

  it('refuses any other account before any provider is called', async () => {
    storedAccountEmails.set(USER, 'learner@example.com');
    const regenerate = await answeredConversation();

    await expect(regenerate()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(fakeProviderCalls).toEqual([]);
  });

  it('asks OpenAI itself and never Anthropic for the ops owner', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    const requests = captureProviderRequests({ text: 'New reply' });
    const regenerate = await answeredConversation();

    await regenerate();

    expect(requests.openai.requests).toHaveLength(1);
    expect(requests.openai.requests[0]).toMatchObject({ store: false });
    expect(requests.elsewhere).toEqual([]);
  });

  it('sends nothing to OpenAI for any other account', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(USER, 'learner@example.com');
    const requests = captureProviderRequests();
    const regenerate = await answeredConversation();

    await expect(regenerate()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
  });

  it('sends nothing to OpenAI for the ops owner address while it is unconfirmed', async () => {
    restoreBuiltProviders();
    storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
    unconfirmedAccounts.add(USER);
    const requests = captureProviderRequests();
    const regenerate = await answeredConversation();

    await expect(regenerate()).rejects.toBeInstanceOf(
      AiProviderUnavailableError
    );

    expect(requests).toMatchObject({ openai: { requests: [] }, elsewhere: [] });
  });
});
