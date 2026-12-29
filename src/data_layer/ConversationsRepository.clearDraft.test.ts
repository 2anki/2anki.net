import type { Knex } from 'knex';

import { ConversationsRepository } from './ConversationsRepository';
import { createChatDatabase } from '../test/chatDatabase';

const OWNER = 1;
const OTHER_USER = 2;

describe('ConversationsRepository.clearDraftIfUnchanged', () => {
  let database: Knex;
  let repository: ConversationsRepository;

  beforeEach(async () => {
    database = await createChatDatabase();
    repository = new ConversationsRepository(database);
  });

  afterEach(async () => {
    await database.destroy();
  });

  async function insertConversation(row: {
    userId: number;
    draft: string | null;
    deletedAt?: Date;
  }): Promise<number> {
    const [inserted] = await database('conversations')
      .insert({
        user_id: row.userId,
        title: 'Biology',
        draft_content: row.draft,
        deleted_at: row.deletedAt ?? null,
      })
      .returning<{ id: number }[]>('id');
    return inserted.id;
  }

  async function draftOf(conversationId: number): Promise<string | null> {
    const row = await database('conversations')
      .where({ id: conversationId })
      .first<{ draft_content: string | null }>('draft_content');
    return row.draft_content;
  }

  it('clears the draft when it still matches the sent prompt', async () => {
    const id = await insertConversation({
      userId: OWNER,
      draft: 'Explain osmosis',
    });

    await repository.clearDraftIfUnchanged({
      userId: OWNER,
      conversationId: id,
      expectedDraft: 'Explain osmosis',
    });

    expect(await draftOf(id)).toBeNull();
  });

  it('keeps a draft that changed since the prompt was sent', async () => {
    const id = await insertConversation({
      userId: OWNER,
      draft: 'Explain diffusion',
    });

    await repository.clearDraftIfUnchanged({
      userId: OWNER,
      conversationId: id,
      expectedDraft: 'Explain osmosis',
    });

    expect(await draftOf(id)).toBe('Explain diffusion');
  });

  it('does not touch a soft-deleted conversation', async () => {
    const id = await insertConversation({
      userId: OWNER,
      draft: 'Explain osmosis',
      deletedAt: new Date('2026-12-01T00:00:00.000Z'),
    });

    await repository.clearDraftIfUnchanged({
      userId: OWNER,
      conversationId: id,
      expectedDraft: 'Explain osmosis',
    });

    expect(await draftOf(id)).toBe('Explain osmosis');
  });

  it("does not touch another user's conversation", async () => {
    const id = await insertConversation({
      userId: OTHER_USER,
      draft: 'Explain osmosis',
    });

    await repository.clearDraftIfUnchanged({
      userId: OWNER,
      conversationId: id,
      expectedDraft: 'Explain osmosis',
    });

    expect(await draftOf(id)).toBe('Explain osmosis');
  });
});
