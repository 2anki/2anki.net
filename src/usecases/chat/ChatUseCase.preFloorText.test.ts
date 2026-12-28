import { vi } from 'vitest';
import { ChatUseCase } from './ChatUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';
import { ClearExpiredChatAttachmentTextUseCase } from './ClearExpiredChatAttachmentTextUseCase';
import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { fakeAnthropicStreaming } from '../../test/fakes/anthropicClient';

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

const OWNER = 2;
const STORED_TEXT =
  '<file name="notes.md">Mitochondria are the powerhouse.</file>';
const TYPED_TEXT = 'Make cards from my notes';

describe('document text stored before the sweep floor', () => {
  beforeEach(() => {
    resetAiSpendClaims();
    resetInflightReservations();
    resetAiBudgetEdge();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is left out of a follow-up past 90 days while the sweep keeps the row', async () => {
    const messagesRepo = new InMemoryChatMessagesRepository();
    const conversationsRepo = new InMemoryConversationsRepository();
    const { stream } = fakeAnthropicStreaming([
      { type: 'text', text: 'answer' },
    ]);
    const useCase = new ChatUseCase(messagesRepo, conversationsRepo, {
      messages: { stream },
    } as never);
    const conversationId = await conversationsRepo.create({
      userId: OWNER,
      title: 'Seeded',
    });
    const turns = [
      {
        role: 'user' as const,
        content: TYPED_TEXT,
        attachmentText: STORED_TEXT,
      },
      { role: 'assistant' as const, content: 'old assistant reply' },
    ];
    for (const turn of turns) {
      await messagesRepo.insert({ userId: OWNER, conversationId, ...turn });
      conversationsRepo.recordMessage({
        userId: OWNER,
        conversationId,
        ...turn,
      });
    }

    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));
    const cleared = await new ClearExpiredChatAttachmentTextUseCase(
      messagesRepo
    ).execute();
    await useCase.execute({
      user: { owner: OWNER },
      content: 'One more card please',
      conversationHistory: [],
      conversationId,
    });

    const sent = stream.mock.calls[0][0].messages
      .map((m: { content: unknown }) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
      )
      .join('\n');
    expect(cleared).toBe(0);
    expect(sent).not.toContain('Mitochondria are the powerhouse.');
    expect(sent).toContain(TYPED_TEXT);
    expect(
      messagesRepo
        .getAll()
        .find((row) => row.role === 'user' && row.content === TYPED_TEXT)
        ?.attachment_text
    ).toBe(STORED_TEXT);
  });
});
