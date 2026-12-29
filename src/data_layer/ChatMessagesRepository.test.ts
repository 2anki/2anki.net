import knex from 'knex';

import { ChatMessagesRepository } from './ChatMessagesRepository';

describe('ChatMessagesRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new ChatMessagesRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('reads each message with the time it was sent, oldest first', () => {
    const { sql, bindings } = repository
      .buildListForConversationQuery({ userId: 42, conversationId: 9 })
      .toSQL();

    expect(sql).toBe(
      'select "role", "content", "attachment_text", "created_at" from "chat_messages" ' +
        'where "user_id" = ? and "conversation_id" = ? ' +
        'order by "created_at" asc, "id" asc'
    );
    expect(bindings).toEqual([42, 9]);
  });

  it('lists the assistant replies of one conversation, newest first', () => {
    const { sql, bindings } = repository
      .buildListAssistantInConversationQuery({ userId: 42, conversationId: 9 })
      .toSQL();

    expect(sql).toBe(
      'select "id", "content" from "chat_messages" ' +
        'where "user_id" = ? and "conversation_id" = ? and "role" = ? ' +
        'order by "created_at" desc, "id" desc'
    );
    expect(bindings).toEqual([42, 9, 'assistant']);
  });

  it('clears stored document text only inside the given window', () => {
    const from = new Date('2026-12-28T00:00:00Z');
    const before = new Date('2027-01-20T00:00:00Z');

    const { sql, bindings } = repository
      .buildClearAttachmentTextQuery({ from, before })
      .toSQL();

    expect(sql).toBe(
      'update "chat_messages" set "attachment_text" = ? ' +
        'where "attachment_text" is not null ' +
        'and "created_at" >= ? and "created_at" < ?'
    );
    expect(bindings).toEqual([null, from, before]);
  });
});
