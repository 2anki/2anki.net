import { vi } from 'vitest';
import type { Knex } from 'knex';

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

import { ChatConversationNotFoundError, ChatUseCase } from './ChatUseCase';
import { ConversationsUseCase } from './ConversationsUseCase';
import { ConversationsRepository } from '../../data_layer/ConversationsRepository';
import { ChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { createChatDatabase } from '../../test/chatDatabase';

const OWNER = 1;

function anthropicFinishingAfter(beforeReplyFinishes: () => Promise<void>) {
  return {
    messages: {
      stream: vi.fn().mockReturnValue({
        on: vi.fn().mockReturnThis(),
        finalMessage: vi.fn().mockImplementation(async () => {
          await beforeReplyFinishes();
          return { content: [{ type: 'text', text: 'Q: Late?\nA: Yes' }] };
        }),
      }),
    },
  };
}

describe('a reply that finishes after its chat was deleted', () => {
  let database: Knex;

  beforeEach(async () => {
    resetAiSpendClaims();
    resetInflightReservations();
    resetAiBudgetEdge();
    database = await createChatDatabase();
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('does not write any message back into the deleted chat', async () => {
    const conversations = new ConversationsRepository(database);
    const messages = new ChatMessagesRepository(database);
    const conversationId = await conversations.create({
      userId: OWNER,
      title: 'Deleted while replying',
    });
    await messages.insert({
      userId: OWNER,
      conversationId,
      role: 'user',
      content: 'An earlier invented note',
    });
    const deleteChat = () =>
      new ConversationsUseCase(conversations)
        .delete({ userId: OWNER, conversationId })
        .then(() => undefined);
    const chat = new ChatUseCase(
      messages,
      conversations,
      anthropicFinishingAfter(deleteChat) as never
    );

    const reply = chat.execute({
      user: { owner: OWNER },
      content: 'Another invented note',
      conversationHistory: [],
      conversationId,
    });

    await expect(reply).rejects.toBeInstanceOf(ChatConversationNotFoundError);
    expect(
      await database('chat_messages').where({ user_id: OWNER }).select('id')
    ).toEqual([]);
    expect(
      await database('conversations').where({ user_id: OWNER }).select('id')
    ).toEqual([]);
  });

  it('does not write a regenerated reply back into the deleted chat', async () => {
    const conversations = new ConversationsRepository(database);
    const messages = new ChatMessagesRepository(database);
    const conversationId = await conversations.create({
      userId: OWNER,
      title: 'Deleted while regenerating',
    });
    await messages.insert({
      userId: OWNER,
      conversationId,
      role: 'user',
      content: 'An earlier invented note',
      attachmentText: 'An invented extracted excerpt',
    });
    await messages.insert({
      userId: OWNER,
      conversationId,
      role: 'assistant',
      content: 'Q: Early?\nA: Yes',
    });
    const deleteChat = () =>
      new ConversationsUseCase(conversations)
        .delete({ userId: OWNER, conversationId })
        .then(() => undefined);
    const chat = new ChatUseCase(
      messages,
      conversations,
      anthropicFinishingAfter(deleteChat) as never
    );

    await expect(
      chat.regenerate({ user: { owner: OWNER }, conversationId })
    ).rejects.toBeInstanceOf(ChatConversationNotFoundError);
    expect(
      await database('chat_messages').where({ user_id: OWNER }).select('id')
    ).toEqual([]);
  });
});
