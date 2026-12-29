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

describe('ChatUseCase regenerate when removing the replaced reply fails', () => {
  it('loses neither the earlier reply nor the new one', async () => {
    const messagesRepo = new InMemoryChatMessagesRepository();
    const conversationsRepo = new InMemoryConversationsRepository();
    const { stream } = fakeAnthropicStreaming([
      { type: 'text', text: 'New reply' },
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
      content: 'Old reply',
    });
    vi.spyOn(messagesRepo, 'deleteById').mockRejectedValue(
      new Error('delete failed')
    );

    await expect(
      useCase.regenerate({ user: USER, conversationId, templateSlug: 'cloze' })
    ).rejects.toThrow('delete failed');

    expect(
      messagesRepo.getAll().map((m) => ({ role: m.role, content: m.content }))
    ).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'Old reply' },
      { role: 'assistant', content: 'New reply' },
    ]);
  });
});

describe('ChatUseCase regenerate to MCQ when the model asks a question', () => {
  it('still replaces the earlier reply with the question, as before this change', async () => {
    const messagesRepo = new InMemoryChatMessagesRepository();
    const conversationsRepo = new InMemoryConversationsRepository();
    const { stream } = fakeAnthropicStreaming([
      {
        type: 'tool_use',
        name: 'reply_without_cards',
        input: { message: 'Which chapter should the quiz cover?' },
      },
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
      content: 'Old reply',
    });

    await useCase.regenerate({
      user: USER,
      conversationId,
      templateSlug: 'mcq',
    });

    expect(
      messagesRepo.getAll().map((m) => ({ role: m.role, content: m.content }))
    ).toEqual([
      { role: 'user', content: 'First question' },
      {
        role: 'assistant',
        content: 'Which chapter should the quiz cover?',
      },
    ]);
  });
});
