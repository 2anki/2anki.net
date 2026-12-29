import { ChatUseCase } from './ChatUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';
import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { fakeAnthropicStreaming } from '../../test/fakes/anthropicClient';

const USER = { owner: 1 } as const;

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
});

describe('ChatUseCase follow-up send', () => {
  it('keeps the earlier reply when a normal message is answered', async () => {
    const messagesRepo = new InMemoryChatMessagesRepository();
    const conversationsRepo = new InMemoryConversationsRepository();
    const { stream } = fakeAnthropicStreaming([
      { type: 'text', text: 'Second reply' },
    ]);
    const useCase = new ChatUseCase(messagesRepo, conversationsRepo, {
      messages: { stream },
    } as never);
    const conversationId = await conversationsRepo.create({
      userId: USER.owner,
      title: 'Existing',
    });
    await messagesRepo.insert({
      userId: USER.owner,
      conversationId,
      role: 'user',
      content: 'First question',
    });
    await messagesRepo.insert({
      userId: USER.owner,
      conversationId,
      role: 'assistant',
      content: 'First reply',
    });

    await useCase.execute({
      user: USER,
      content: 'Second question',
      conversationHistory: [],
      conversationId,
    });

    expect(
      messagesRepo.getAll().map((m) => ({ role: m.role, content: m.content }))
    ).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First reply' },
      { role: 'user', content: 'Second question' },
      { role: 'assistant', content: 'Second reply' },
    ]);
  });
});
