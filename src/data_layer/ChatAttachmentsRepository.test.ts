import type { Knex } from 'knex';
import { ChatAttachmentsRepository } from './ChatAttachmentsRepository';
import { ConversationsRepository } from './ConversationsRepository';
import { ChatMessagesRepository } from './ChatMessagesRepository';
import { createChatDatabase } from '../test/chatDatabase';

describe('ChatAttachmentsRepository.deleteOlderThan', () => {
  let database: Knex;

  beforeEach(async () => {
    database = await createChatDatabase();
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('removes only attachment records older than the cutoff and keeps their messages', async () => {
    const conversationId = await new ConversationsRepository(database).create({
      userId: 5,
      title: 'Attachments',
    });
    const messages = new ChatMessagesRepository(database);
    const messageId = await messages.insert({
      userId: 5,
      conversationId,
      role: 'user',
      content: 'An invented note',
    });
    await database('chat_attachments').insert([
      {
        message_id: messageId,
        user_id: 5,
        s3_key: 'old',
        filename: 'old.pdf',
        content_type: 'application/pdf',
        byte_size: 1,
        created_at: new Date('2026-01-01T00:00:00Z'),
      },
      {
        message_id: messageId,
        user_id: 5,
        s3_key: 'recent',
        filename: 'recent.pdf',
        content_type: 'application/pdf',
        byte_size: 1,
        created_at: new Date('2026-12-01T00:00:00Z'),
      },
    ]);

    const removed = await new ChatAttachmentsRepository(
      database
    ).deleteOlderThan(new Date('2026-06-01T00:00:00Z'));

    expect(removed).toBe(1);
    expect(
      await database('chat_attachments').select('s3_key').orderBy('id')
    ).toEqual([{ s3_key: 'recent' }]);
    expect(
      await messages.listForConversation({ userId: 5, conversationId })
    ).toEqual([
      {
        role: 'user',
        content: 'An invented note',
        attachmentText: null,
        createdAt: expect.any(Date),
      },
    ]);
  });
});
