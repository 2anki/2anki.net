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
  patch: vi.fn().mockResolvedValue({}),
  del: vi.fn(),
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { get, patch, post } from '../../lib/backend/api';

const mockUseUserLocals = vi.mocked(useUserLocals);
const mockPost = post as ReturnType<typeof vi.fn>;
const mockGet = get as ReturnType<typeof vi.fn>;
const mockPatch = patch as ReturnType<typeof vi.fn>;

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

describe('ChatPanel — note type picker after a refused regenerate', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue(consentedLocals);
    mockPost.mockReset();
    mockPatch.mockClear();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('shows the note type of the cards still on screen and saves the chosen one for the next message', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'regenerate_unanswered_turn' } },
      ])
    );
    render(
      <MemoryRouter>
        <ChatPanel
          initialConversationId={7}
          initialTemplateSlug="basic"
          initialMessages={[
            { role: 'user', content: 'Study France' },
            {
              role: 'assistant',
              content: 'Reply',
              cards: [{ front: 'Capital?', back: 'Paris' }],
            },
          ]}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );

    await screen.findByText(
      "Your last message has no reply yet, so the cards above can't be rebuilt. Send that message again first."
    );
    expect(
      screen
        .getAllByRole('button', { name: /^Note type: / })
        .map((b) => b.getAttribute('aria-label'))
    ).toEqual(['Note type: Basic']);
    expect(mockPatch).toHaveBeenCalledWith(
      '/api/chat/conversations/7/template',
      { templateSlug: 'cloze' }
    );
    await waitFor(() => {
      expect(screen.getByText('Capital?')).toBeInTheDocument();
    });
  });
});
