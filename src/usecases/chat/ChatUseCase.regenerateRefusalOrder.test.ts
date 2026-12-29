import { vi } from 'vitest';
import { ChatUseCase } from './ChatUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';
import { InMemoryChatAttachmentsRepository } from '../../data_layer/ChatAttachmentsRepository';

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

import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { fakeAnthropicStreaming } from '../../test/fakes/anthropicClient';

const USER = { owner: 2 } as const;
const CUT_TEXT = `<file name="notes.md">${'A'.repeat(25_000)}</file>`;

const unusedStorage = {
  async uploadFile(): Promise<void> {},
  async getFileContents(): Promise<{ Body: Buffer | undefined }> {
    throw new Error('storage should not be read');
  },
};

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

describe('regenerate when the latest turn is unanswered and the answered turn had cut text', () => {
  it('refuses as an unanswered turn before the cut-text check', async () => {
    const messagesRepo = new InMemoryChatMessagesRepository();
    const conversationsRepo = new InMemoryConversationsRepository();
    const { stream } = fakeAnthropicStreaming([
      { type: 'text', text: 'fresh' },
    ]);
    const useCase = new ChatUseCase(
      messagesRepo,
      conversationsRepo,
      { messages: { stream } } as never,
      new InMemoryChatAttachmentsRepository(),
      unusedStorage
    );
    const conversationId = await conversationsRepo.create({
      userId: USER.owner,
      title: 'Seeded',
    });
    const turns = [
      {
        role: 'user' as const,
        content: 'Make cards from my notes',
        attachmentText: CUT_TEXT,
      },
      { role: 'assistant' as const, content: 'old assistant reply' },
      { role: 'user' as const, content: 'And a follow-up' },
    ];
    for (const turn of turns) {
      await messagesRepo.insert({
        userId: USER.owner,
        conversationId,
        ...turn,
      });
      conversationsRepo.recordMessage({
        userId: USER.owner,
        conversationId,
        ...turn,
      });
    }

    await expect(
      useCase.regenerate({ user: USER, conversationId })
    ).rejects.toMatchObject({ name: 'ChatRegenerateUnansweredTurnError' });

    expect(stream).not.toHaveBeenCalled();
    expect(
      messagesRepo
        .getAll()
        .filter((r) => r.role === 'assistant')
        .map((r) => r.content)
    ).toEqual(['old assistant reply']);
  });
});
