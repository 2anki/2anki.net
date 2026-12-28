import type { IChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { chatAttachmentRetentionCutoff } from '../../lib/storage/chatAttachmentKeys';

export const CHAT_ATTACHMENT_TEXT_SWEEP_FLOOR = new Date(
  '2026-12-28T00:00:00.000Z'
);

export class ClearExpiredChatAttachmentTextUseCase {
  constructor(
    private readonly messagesRepo: Pick<
      IChatMessagesRepository,
      'clearAttachmentTextCreatedBetween'
    >
  ) {}

  execute(): Promise<number> {
    return this.messagesRepo.clearAttachmentTextCreatedBetween({
      from: CHAT_ATTACHMENT_TEXT_SWEEP_FLOOR,
      before: chatAttachmentRetentionCutoff(),
    });
  }
}
