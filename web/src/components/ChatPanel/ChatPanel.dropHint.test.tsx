import { fireEvent, render, screen } from '@testing-library/react';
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
  get: vi.fn().mockResolvedValue({ used: 0, limit: 20 }),
  patch: vi.fn(),
  del: vi.fn(),
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';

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

describe('ChatPanel drop overlay', () => {
  beforeEach(() => {
    vi.mocked(useUserLocals).mockReturnValue(consentedLocals);
  });

  it('names the accepted formats and limits while a file is dragged over the composer', () => {
    render(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    );

    fireEvent.dragOver(
      screen.getByRole('region', { name: 'Chat composer with file drop zone' })
    );

    expect(
      screen.getByText(
        'Attach a PDF, image, Word document (.docx), ZIP, Markdown, or text file. A message carries up to 5 files, 10 MB each.'
      )
    ).toBeInTheDocument();
  });
});
