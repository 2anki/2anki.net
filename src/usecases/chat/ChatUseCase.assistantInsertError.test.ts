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
import { ConversationsRepository } from '../../data_layer/ConversationsRepository';
import { ChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { resetAiSpendClaims } from '../../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { createChatDatabase } from '../../test/chatDatabase';

const OWNER = 1;

function anthropicReplying() {
  return {
    messages: {
      stream: vi.fn().mockReturnValue({
        on: vi.fn().mockReturnThis(),
        finalMessage: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Q: Saved?\nA: No' }],
        }),
      }),
    },
  };
}

describe('saving the assistant reply when the database refuses it', () => {
  let database: Knex;
  let conversations: ConversationsRepository;
  let messages: ChatMessagesRepository;
  let conversationId: number;

  beforeEach(async () => {
    resetAiSpendClaims();
    resetInflightReservations();
    resetAiBudgetEdge();
    database = await createChatDatabase();
    conversations = new ConversationsRepository(database);
    messages = new ChatMessagesRepository(database);
    conversationId = await conversations.create({
      userId: OWNER,
      title: 'An invented chat',
    });
    await conversations.saveDraft({
      userId: OWNER,
      conversationId,
      content: 'An invented note',
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.destroy();
  });

  function refuseAssistantInsertWith(error: Error) {
    const insert = messages.insert.bind(messages);
    vi.spyOn(messages, 'insert').mockImplementation(async (row) => {
      if (row.role === 'assistant') throw error;
      return insert(row);
    });
  }

  function sendNote() {
    return new ChatUseCase(
      messages,
      conversations,
      anthropicReplying() as never
    ).execute({
      user: { owner: OWNER },
      content: 'An invented note',
      conversationHistory: [],
      conversationId,
    });
  }

  it('answers conversation not found on a Postgres foreign-key violation', async () => {
    refuseAssistantInsertWith(
      Object.assign(new Error('fk'), { code: '23503' })
    );
    const touch = vi.spyOn(conversations, 'touch');

    await expect(sendNote()).rejects.toBeInstanceOf(
      ChatConversationNotFoundError
    );
    expect(touch).not.toHaveBeenCalled();
    const conversation = await conversations.findForUser({
      userId: OWNER,
      conversationId,
    });
    expect(conversation?.draft).toBe('An invented note');
  });

  it('rethrows any other database error unchanged', async () => {
    const uniqueViolation = Object.assign(new Error('unique'), {
      code: '23505',
    });
    refuseAssistantInsertWith(uniqueViolation);

    await expect(sendNote()).rejects.toBe(uniqueViolation);
  });
});
