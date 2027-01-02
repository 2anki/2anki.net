import { ConversationsUseCase } from './ConversationsUseCase';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';

const USER = 1;

describe('ConversationsUseCase.get under a basic note type', () => {
  it('shows stray cloze from a saved reply as basic cards when the note type is basic', async () => {
    const repo = new InMemoryConversationsRepository();
    const useCase = new ConversationsUseCase(repo);
    const id = await repo.create({ userId: USER, title: 'Cards' });
    await repo.saveTemplate({
      userId: USER,
      conversationId: id,
      templateSlug: 'basic',
    });
    repo.recordMessage({
      userId: USER,
      conversationId: id,
      role: 'assistant',
      content: '```json\n[{"front":"{{c1::a}} and {{c2::b}}","back":""}]\n```',
    });

    const result = await useCase.get({ userId: USER, conversationId: id });
    const assistant = result?.messages.find((m) => m.role === 'assistant');
    expect(assistant?.cards).toEqual([
      expect.objectContaining({ front: '[...] and [...]', back: 'a, b' }),
    ]);
  });
});
