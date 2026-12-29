import { vi } from 'vitest';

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

import { TagCardsUseCase } from './TagCardsUseCase';
import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { fakeAnthropicReplying } from '../../test/fakes/anthropicClient';

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

describe('TagCardsUseCase without a conversationId', () => {
  it('returns only the tags, with no saved field', async () => {
    const { client } = fakeAnthropicReplying('[["geography"]]');
    const repo = {
      insert: vi.fn(),
      listForConversation: vi.fn().mockResolvedValue([]),
      findLatestAssistantInConversation: vi.fn(),
      listAssistantInConversation: vi.fn(),
      updateContent: vi.fn(),
      deleteById: vi.fn(),
      deleteAllForUser: vi.fn(),
      clearAttachmentTextCreatedBetween: vi.fn(),
    };
    const useCase = new TagCardsUseCase(client, repo);

    const result = await useCase.execute({
      cards: [{ front: 'q', back: 'a' }],
      userId: 7,
    });

    expect(result).toEqual({ tags: [['geography']] });
  });
});
