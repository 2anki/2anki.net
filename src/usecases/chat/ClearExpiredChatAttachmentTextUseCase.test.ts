import { vi } from 'vitest';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import {
  CHAT_ATTACHMENT_TEXT_SWEEP_FLOOR,
  ClearExpiredChatAttachmentTextUseCase,
} from './ClearExpiredChatAttachmentTextUseCase';

const USER_ID = 7;
const STORED_TEXT = '<file name="notes.md">Krebs cycle</file>';

async function insertUserTurnAt(
  repo: InMemoryChatMessagesRepository,
  sentAt: string,
  content: string
): Promise<number> {
  vi.setSystemTime(new Date(sentAt));
  return repo.insert({
    userId: USER_ID,
    conversationId: 1,
    role: 'user',
    content,
    attachmentText: STORED_TEXT,
  });
}

function storedTextById(
  repo: InMemoryChatMessagesRepository
): Record<number, string | null> {
  return Object.fromEntries(
    repo.getAll().map((row) => [row.id, row.attachment_text])
  );
}

describe('ClearExpiredChatAttachmentTextUseCase', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts sweeping at the day the 90-day rule for document text shipped', () => {
    expect(CHAT_ATTACHMENT_TEXT_SWEEP_FLOOR.toISOString()).toBe(
      '2026-12-28T00:00:00.000Z'
    );
  });

  it('clears only text stored on or after the floor and older than 90 days', async () => {
    const repo = new InMemoryChatMessagesRepository();
    const beforeFloor = await insertUserTurnAt(
      repo,
      '2026-09-01T00:00:00Z',
      'old question'
    );
    const expired = await insertUserTurnAt(
      repo,
      '2027-01-10T00:00:00Z',
      'expired question'
    );
    const recent = await insertUserTurnAt(
      repo,
      '2027-03-01T00:00:00Z',
      'recent question'
    );
    vi.setSystemTime(new Date('2027-04-20T00:00:00Z'));

    const cleared = await new ClearExpiredChatAttachmentTextUseCase(
      repo
    ).execute();

    expect(cleared).toBe(1);
    expect(storedTextById(repo)).toEqual({
      [beforeFloor]: STORED_TEXT,
      [expired]: null,
      [recent]: STORED_TEXT,
    });
  });

  it('keeps the typed message when it clears the text', async () => {
    const repo = new InMemoryChatMessagesRepository();
    await insertUserTurnAt(repo, '2027-01-10T00:00:00Z', 'expired question');
    vi.setSystemTime(new Date('2027-04-20T00:00:00Z'));

    await new ClearExpiredChatAttachmentTextUseCase(repo).execute();

    expect(repo.getAll()).toEqual([
      expect.objectContaining({
        content: 'expired question',
        attachment_text: null,
      }),
    ]);
  });

  it('clears nothing on the first run after the change ships', async () => {
    const repo = new InMemoryChatMessagesRepository();
    await insertUserTurnAt(repo, '2026-01-01T00:00:00Z', 'a year old');
    await insertUserTurnAt(repo, '2026-12-27T23:59:59Z', 'the day before');
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));

    const cleared = await new ClearExpiredChatAttachmentTextUseCase(
      repo
    ).execute();

    expect(cleared).toBe(0);
    expect(repo.getAll().map((row) => row.attachment_text)).toEqual([
      STORED_TEXT,
      STORED_TEXT,
    ]);
  });

  it('keeps text stored exactly 90 days ago, as the file sweep does', async () => {
    const repo = new InMemoryChatMessagesRepository();
    await insertUserTurnAt(repo, '2027-01-10T00:00:00Z', 'boundary');
    vi.setSystemTime(new Date('2027-04-10T00:00:00Z'));

    const cleared = await new ClearExpiredChatAttachmentTextUseCase(
      repo
    ).execute();

    expect(cleared).toBe(0);
  });
});
