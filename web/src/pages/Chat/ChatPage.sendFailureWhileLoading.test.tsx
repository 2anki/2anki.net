import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import ChatPage from './ChatPage';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: {
      locals: { owner: 1, patreon: false, subscriber: true },
      user: { patreon: false, chat_consent_at: '2026-01-01T00:00:00.000Z' },
    },
    refetch: vi.fn(),
  }),
}));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
  patch: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

import { get, post } from '../../lib/backend/api';

const mockGet = get as ReturnType<typeof vi.fn>;
const mockPost = post as ReturnType<typeof vi.fn>;

function detail(id: number, title: string, text: string) {
  return {
    id,
    title,
    draft: null,
    templateSlug: null,
    createdAt: '2026-06-10T00:00:00.000Z',
    updatedAt: '2026-06-10T00:00:00.000Z',
    messages: [
      {
        id: id * 10,
        role: 'user',
        content: text,
        createdAt: '2026-06-10T00:00:00.000Z',
      },
    ],
  };
}

function rowFor(title: string): HTMLElement {
  const sidebar = screen.getByRole('complementary', { hidden: true });
  return within(sidebar).getByText(title).closest('li') as HTMLElement;
}

describe('ChatPage — a failed send while another chat loads', () => {
  it('stays on the open chat with the prompt back and drops the other load', async () => {
    let resolveAlpha!: (value: unknown) => void;
    const alpha = new Promise((resolve) => {
      resolveAlpha = resolve;
    });
    mockGet.mockImplementation((url: string) => {
      if (url === '/api/chat/conversations') {
        return Promise.resolve({
          conversations: [
            { id: 1, title: 'Alpha', updatedAt: '2026-06-10T00:00:00.000Z' },
            { id: 2, title: 'Beta', updatedAt: '2026-06-09T00:00:00.000Z' },
          ],
        });
      }
      if (url === '/api/chat/conversations/1') return alpha;
      if (url === '/api/chat/conversations/2') {
        return Promise.resolve(detail(2, 'Beta', 'Beta question'));
      }
      return Promise.resolve({ used: 0, limit: 20 });
    });
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
    render(
      <MemoryRouter initialEntries={['/chat']}>
        <Routes>
          <Route path="/chat" element={<ChatPage />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');

    fireEvent.click(screen.getByText('Alpha'));
    const input = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Beta follow-up' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(input.value).toBe('Beta follow-up'));
    resolveAlpha(detail(1, 'Alpha', 'Alpha question'));
    await alpha;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('Beta question')).toBeInTheDocument();
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(rowFor('Beta').className).toMatch(/itemActive/);
    expect(input.value).toBe('Beta follow-up');
  });
});
