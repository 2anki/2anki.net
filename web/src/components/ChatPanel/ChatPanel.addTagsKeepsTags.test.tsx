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

const mockPost = post as ReturnType<typeof vi.fn>;
const mockGet = get as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.mocked(useUserLocals).mockReturnValue({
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
  } as ReturnType<typeof useUserLocals>);
  mockPost.mockReset();
  mockGet.mockResolvedValue({ used: 0, limit: 20 });
  Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:test'),
    revokeObjectURL: vi.fn(),
  });
});

describe('ChatPanel — add tags leaves an untagged card alone', () => {
  it('gives no tags to a card the model returned an empty list for', async () => {
    mockPost
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ tags: [['anatomy'], []], saved: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        blob: () => Promise.resolve(new Blob()),
      });
    render(
      <MemoryRouter>
        <ChatPanel
          initialMessages={[
            {
              role: 'assistant',
              content: '',
              cards: [
                { front: 'Q1', back: 'A1' },
                { front: 'Q2', back: 'A2' },
              ],
            },
          ]}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));
    expect(await screen.findByText('Tags added to 1 card')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/deck',
        expect.objectContaining({
          cards: [
            { front: 'Q1', back: 'A1', tags: ['anatomy'] },
            { front: 'Q2', back: 'A2' },
          ],
        })
      );
    });
  });
});
