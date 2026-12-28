import { vi } from 'vitest';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { ClearExpiredChatAttachmentTextUseCase } from './ClearExpiredChatAttachmentTextUseCase';

describe('the chat attachment text sweep run by both blue and green at boot', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears nothing on a second run', async () => {
    const repo = new InMemoryChatMessagesRepository();
    vi.setSystemTime(new Date('2027-01-10T00:00:00Z'));
    await repo.insert({
      userId: 7,
      conversationId: 1,
      role: 'user',
      content: 'expired question',
      attachmentText: '<file name="notes.md">Krebs cycle</file>',
    });
    vi.setSystemTime(new Date('2027-04-20T00:00:00Z'));
    const sweep = new ClearExpiredChatAttachmentTextUseCase(repo);

    const firstRun = await sweep.execute();
    const secondRun = await sweep.execute();

    expect([firstRun, secondRun]).toEqual([1, 0]);
    expect(repo.getAll().map((row) => row.attachment_text)).toEqual([null]);
  });
});
