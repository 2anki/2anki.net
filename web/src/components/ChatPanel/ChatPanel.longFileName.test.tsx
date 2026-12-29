import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(() => ({
    data: {
      locals: {
        owner: 1,
        patreon: false,
        subscriber: true,
        subscriptionInfo: { active: true, email: '', linked_email: '' },
      },
      linked_email: '',
      user: {
        id: 1,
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
  })),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn().mockResolvedValue({ used: 0, limit: 20 }),
  patch: vi.fn(),
  del: vi.fn(),
}));

const LONG_FILE = 'Qzx synthetic lecture notes on photosynthesis.pdf';
const SHORTENED_FILE = 'Qzx synthetic lecture not….pdf';

describe('ChatPanel with an attached file name over 32 characters', () => {
  it('describes the Remove file button with the shortened visible name', async () => {
    render(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    );
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['%PDF'], LONG_FILE, { type: 'application/pdf' })],
      },
    });

    const remove = await screen.findByRole('button', {
      name: 'Remove file',
      description: SHORTENED_FILE,
    });
    expect(remove).not.toHaveAttribute('title');
    expect(screen.queryByText(LONG_FILE)).toBeNull();
  });
});
