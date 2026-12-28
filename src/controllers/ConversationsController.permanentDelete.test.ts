import { vi } from 'vitest';
import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import ConversationsController from './ConversationsController';
import { ConversationsUseCase } from '../usecases/chat/ConversationsUseCase';
import { DeleteAllConversationsUseCase } from '../usecases/chat/DeleteAllConversationsUseCase';
import { ConversationsRepository } from '../data_layer/ConversationsRepository';
import { ChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { ChatAttachmentsRepository } from '../data_layer/ChatAttachmentsRepository';
import { createChatDatabase } from '../test/chatDatabase';

const OWNER = 101;
const OTHER_ACCOUNT = 202;
const INVENTED_NOTE = 'Make cards from my notes on the Krebs cycle';
const EXTRACTED_EXCERPT =
  'Extracted excerpt: citrate is formed from acetyl-CoA and oxaloacetate.';

function buildRes(owner: number): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
    locals: { owner },
  } as unknown as Response;
}

function deleteRequest(conversationId: number): Request {
  return { params: { id: String(conversationId) } } as unknown as Request;
}

async function seedConversation(
  database: Knex,
  input: { userId: number; title: string; note: string; excerpt: string }
): Promise<{ conversationId: number; userMessageId: number }> {
  const conversations = new ConversationsRepository(database);
  const messages = new ChatMessagesRepository(database);
  const conversationId = await conversations.create({
    userId: input.userId,
    title: input.title,
  });
  const userMessageId = await messages.insert({
    userId: input.userId,
    conversationId,
    role: 'user',
    content: input.note,
    attachmentText: input.excerpt,
    hadBinaryAttachments: true,
  });
  await messages.insert({
    userId: input.userId,
    conversationId,
    role: 'assistant',
    content: 'Q: What does citrate synthase make?\nA: Citrate',
  });
  await new ChatAttachmentsRepository(database).insertMany([
    {
      userId: input.userId,
      messageId: userMessageId,
      s3Key: `chat-attachments/${input.userId}/${conversationId}/${userMessageId}/0-notes.pdf`,
      filename: 'notes.pdf',
      contentType: 'application/pdf',
      byteSize: 4,
    },
  ]);
  return { conversationId, userMessageId };
}

async function seedAccounts(database: Knex) {
  const target = await seedConversation(database, {
    userId: OWNER,
    title: 'Biochemistry',
    note: INVENTED_NOTE,
    excerpt: EXTRACTED_EXCERPT,
  });
  const sibling = await seedConversation(database, {
    userId: OWNER,
    title: 'Sibling chat',
    note: 'A second chat that stays',
    excerpt: 'Excerpt kept in the sibling chat',
  });
  const otherAccount = await seedConversation(database, {
    userId: OTHER_ACCOUNT,
    title: 'Someone else',
    note: 'Another account note',
    excerpt: 'Another account excerpt',
  });
  return { target, sibling, otherAccount };
}

function messagesIn(database: Knex, conversationId: number) {
  return database('chat_messages')
    .where({ conversation_id: conversationId })
    .orderBy('id')
    .select('user_id', 'content', 'attachment_text');
}

function attachmentsIn(database: Knex, messageId: number) {
  return database('chat_attachments')
    .where({ message_id: messageId })
    .select('user_id', 's3_key');
}

function buildController(
  database: Knex,
  deleteByPrefix: (prefix: string) => Promise<number>
) {
  const conversations = new ConversationsRepository(database);
  const storage = { deleteByPrefix };
  return new ConversationsController(
    new ConversationsUseCase(conversations, storage),
    new DeleteAllConversationsUseCase(
      conversations,
      new ChatMessagesRepository(database),
      storage
    )
  );
}

describe('DELETE /api/chat/conversations/:id deletes the chat for good', () => {
  let database: Knex;

  beforeEach(async () => {
    database = await createChatDatabase();
  });

  afterEach(async () => {
    await database.destroy();
  });

  it('removes the conversation, its messages, extracted text and attachment records', async () => {
    const { target } = await seedAccounts(database);
    const deleteByPrefix = vi.fn().mockResolvedValue(1);
    const res = buildRes(OWNER);

    await buildController(database, deleteByPrefix).delete(
      deleteRequest(target.conversationId),
      res
    );

    expect(res.status).toHaveBeenCalledWith(204);
    expect(await messagesIn(database, target.conversationId)).toEqual([]);
    expect(await attachmentsIn(database, target.userMessageId)).toEqual([]);
    expect(
      await database('conversations')
        .where({ id: target.conversationId })
        .select('id')
    ).toEqual([]);
    expect(
      await database('chat_messages')
        .whereIn('attachment_text', [EXTRACTED_EXCERPT])
        .orWhere({ content: INVENTED_NOTE })
        .select('id')
    ).toEqual([]);
    expect(deleteByPrefix).toHaveBeenCalledTimes(1);
    expect(deleteByPrefix).toHaveBeenCalledWith(
      `chat-attachments/${OWNER}/${target.conversationId}/`
    );
  });

  it("leaves the owner's other chat and the other account untouched", async () => {
    const { target, sibling, otherAccount } = await seedAccounts(database);

    await buildController(database, vi.fn().mockResolvedValue(0)).delete(
      deleteRequest(target.conversationId),
      buildRes(OWNER)
    );

    expect(await messagesIn(database, sibling.conversationId)).toEqual([
      {
        user_id: OWNER,
        content: 'A second chat that stays',
        attachment_text: 'Excerpt kept in the sibling chat',
      },
      {
        user_id: OWNER,
        content: 'Q: What does citrate synthase make?\nA: Citrate',
        attachment_text: null,
      },
    ]);
    expect(await messagesIn(database, otherAccount.conversationId)).toEqual([
      {
        user_id: OTHER_ACCOUNT,
        content: 'Another account note',
        attachment_text: 'Another account excerpt',
      },
      {
        user_id: OTHER_ACCOUNT,
        content: 'Q: What does citrate synthase make?\nA: Citrate',
        attachment_text: null,
      },
    ]);
    expect(await attachmentsIn(database, sibling.userMessageId)).toHaveLength(
      1
    );
    expect(
      await attachmentsIn(database, otherAccount.userMessageId)
    ).toHaveLength(1);
    expect(
      (await new ConversationsRepository(database).listForUser(OWNER)).map(
        (c) => c.id
      )
    ).toEqual([sibling.conversationId]);
  });

  it('removes the messages when the attachment storage sweep fails', async () => {
    const { target } = await seedAccounts(database);
    const deleteByPrefix = vi
      .fn()
      .mockRejectedValue(new Error('storage unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = buildRes(OWNER);

    await buildController(database, deleteByPrefix).delete(
      deleteRequest(target.conversationId),
      res
    );

    expect(res.status).toHaveBeenCalledWith(204);
    expect(await messagesIn(database, target.conversationId)).toEqual([]);
    expect(await attachmentsIn(database, target.userMessageId)).toEqual([]);
  });

  it("refuses another account's chat and keeps its messages", async () => {
    const { otherAccount } = await seedAccounts(database);
    const deleteByPrefix = vi.fn().mockResolvedValue(0);
    const res = buildRes(OWNER);

    await buildController(database, deleteByPrefix).delete(
      deleteRequest(otherAccount.conversationId),
      res
    );

    expect(res.status).toHaveBeenCalledWith(404);
    expect(await messagesIn(database, otherAccount.conversationId)).toEqual([
      {
        user_id: OTHER_ACCOUNT,
        content: 'Another account note',
        attachment_text: 'Another account excerpt',
      },
      {
        user_id: OTHER_ACCOUNT,
        content: 'Q: What does citrate synthase make?\nA: Citrate',
        attachment_text: null,
      },
    ]);
    expect(deleteByPrefix).not.toHaveBeenCalled();
  });

  it('answers 404 on a second delete of the same chat', async () => {
    const { target } = await seedAccounts(database);
    const controller = buildController(database, vi.fn().mockResolvedValue(0));
    await controller.delete(
      deleteRequest(target.conversationId),
      buildRes(OWNER)
    );
    const res = buildRes(OWNER);

    await controller.delete(deleteRequest(target.conversationId), res);

    expect(res.status).toHaveBeenCalledWith(404);
  });
});
