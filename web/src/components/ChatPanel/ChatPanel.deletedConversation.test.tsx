import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn().mockResolvedValue({}),
  patch: vi.fn(),
  del: vi.fn(),
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { get, post } from '../../lib/backend/api';

const mockUseUserLocals = vi.mocked(useUserLocals);
const mockPost = post as ReturnType<typeof vi.fn>;
const mockGet = get as ReturnType<typeof vi.fn>;

const consentedLocals = {
  data: {
    locals: {
      owner: 1,
      patreon: false,
      subscriber: true,
      subscriptionInfo: { active: true, email: '', linked_email: '' },
    },
    linked_email: '',
    user: {
      id: 1 as import('@server/data_layer/public/Users').UsersId,
      name: 'Test User',
      email: 'test@example.com',
      created_at: null,
      patreon: false,
      chat_consent_at: '2026-01-01T00:00:00.000Z',
    },
  },
  isLoading: false,
  error: null,
  isError: false,
  refetch: vi.fn(),
} as ReturnType<typeof useUserLocals>;

function makeSseResponse(events: Array<{ event: string; data: unknown }>) {
  const encoder = new TextEncoder();
  const chunks = events.map(({ event, data }) =>
    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  );
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream };
}

function typeAndSend(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
    target: { value: text },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}

describe('ChatPanel — resend after the conversation was deleted', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue(consentedLocals);
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('sends earlier turns once after the conversation was deleted', async () => {
    mockPost
      .mockResolvedValueOnce(
        makeSseResponse([
          { event: 'error', data: { type: 'conversation_not_found' } },
        ])
      )
      .mockResolvedValueOnce(
        makeSseResponse([
          { event: 'done', data: { content: 'Cards', conversationId: 9 } },
        ])
      );
    render(
      <MemoryRouter>
        <ChatPanel
          initialConversationId={5}
          initialMessages={[
            { role: 'user', content: 'Earlier question' },
            { role: 'assistant', content: 'Earlier answer' },
          ]}
        />
      </MemoryRouter>
    );

    typeAndSend('First unanswered prompt');
    await screen.findByText('First unanswered prompt');
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledTimes(1);
    });
    await screen.findByRole('alert');

    typeAndSend('Make a card for Rome');

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledTimes(2);
    });
    expect(mockPost.mock.calls[1][1]).toMatchObject({
      content: 'Make a card for Rome',
      conversationId: null,
      history: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer' },
        { role: 'user', content: 'First unanswered prompt' },
      ],
    });
  });
});
