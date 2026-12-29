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
const DAY_MS = 24 * 60 * 60 * 1000;
const SENT_AT = new Date('2027-01-10T12:00:00Z');
const CUT_TEXT = `<file name="notes.md">${'A'.repeat(25_000)}</file>`;

class FakeAttachmentBlobStorage {
  store = new Map<string, Buffer>();
  getCalls = 0;

  async uploadFile(name: string, data: Buffer | string): Promise<void> {
    this.store.set(name, Buffer.from(data));
  }

  async getFileContents(key: string): Promise<{ Body: Buffer | undefined }> {
    this.getCalls++;
    const body = this.store.get(key);
    if (body == null) {
      throw new Error('NoSuchKey');
    }
    return { Body: body };
  }
}

function buildUseCase() {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const conversationsRepo = new InMemoryConversationsRepository();
  const attachmentsRepo = new InMemoryChatAttachmentsRepository();
  const storage = new FakeAttachmentBlobStorage();
  const { stream } = fakeAnthropicStreaming([{ type: 'text', text: 'fresh' }]);
  const anthropic = { messages: { stream } };
  const useCase = new ChatUseCase(
    messagesRepo,
    conversationsRepo,
    anthropic as never,
    attachmentsRepo,
    storage
  );
  return {
    messagesRepo,
    conversationsRepo,
    attachmentsRepo,
    storage,
    anthropic,
    useCase,
  };
}

type Deps = ReturnType<typeof buildUseCase>;

async function seedTurn(
  deps: Deps,
  userTurn: { attachmentText: string; hadBinaryAttachments?: boolean }
): Promise<number> {
  const conversationId = await deps.conversationsRepo.create({
    userId: USER.owner,
    title: 'Seeded',
  });
  const turns = [
    { role: 'user' as const, content: 'Make cards from my notes', ...userTurn },
    { role: 'assistant' as const, content: 'old assistant reply' },
  ];
  for (const turn of turns) {
    await deps.messagesRepo.insert({
      userId: USER.owner,
      conversationId,
      ...turn,
    });
    deps.conversationsRepo.recordMessage({
      userId: USER.owner,
      conversationId,
      ...turn,
    });
  }
  return conversationId;
}

function assistantContents(deps: Deps): string[] {
  return deps.messagesRepo
    .getAll()
    .filter((r) => r.role === 'assistant')
    .map((r) => r.content);
}

beforeEach(() => {
  resetAiSpendClaims();
  resetInflightReservations();
  resetAiBudgetEdge();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SENT_AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('regenerate on a turn whose stored text was cut for history', () => {
  it('refuses with text_too_long when the turn is past the 90-day retention', async () => {
    const deps = buildUseCase();
    const conversationId = await seedTurn(deps, { attachmentText: CUT_TEXT });
    vi.setSystemTime(new Date(SENT_AT.getTime() + 91 * DAY_MS));

    await expect(
      deps.useCase.regenerate({ user: USER, conversationId })
    ).rejects.toMatchObject({
      name: 'ChatAttachmentsNotReplayableError',
      reason: 'text_too_long',
    });

    expect(deps.anthropic.messages.stream).not.toHaveBeenCalled();
    expect(assistantContents(deps)).toEqual(['old assistant reply']);
  });

  it('refuses with text_too_long when the turn also carried a retained binary file', async () => {
    const deps = buildUseCase();
    const conversationId = await seedTurn(deps, {
      attachmentText: CUT_TEXT,
      hadBinaryAttachments: true,
    });
    const key = `chat-attachments/${USER.owner}/${conversationId}/1/0-notes.pdf`;
    deps.storage.store.set(key, Buffer.from('%PDF-1.4 fake'));
    await deps.attachmentsRepo.insertMany([
      {
        userId: USER.owner,
        messageId: 1,
        s3Key: key,
        filename: 'notes.pdf',
        contentType: 'application/pdf',
        byteSize: 13,
      },
    ]);

    await expect(
      deps.useCase.regenerate({ user: USER, conversationId })
    ).rejects.toMatchObject({
      name: 'ChatAttachmentsNotReplayableError',
      reason: 'text_too_long',
    });

    expect(deps.anthropic.messages.stream).not.toHaveBeenCalled();
    expect(deps.storage.getCalls).toBe(0);
    expect(assistantContents(deps)).toEqual(['old assistant reply']);
  });
});
