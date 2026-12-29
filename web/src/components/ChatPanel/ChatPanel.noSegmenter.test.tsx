import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('ChatPanel attachment names without Intl.Segmenter', () => {
  const originalSegmenter = Intl.Segmenter;

  beforeEach(() => {
    vi.mocked(useUserLocals).mockReturnValue(consentedLocals);
    (Intl as unknown as { Segmenter?: unknown }).Segmenter = undefined;
  });

  afterEach(() => {
    (Intl as unknown as { Segmenter?: unknown }).Segmenter = originalSegmenter;
  });

  it('drops an emoji that straddles the cut instead of leaving half of it', async () => {
    render(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    );
    const name = `${'x'.repeat(24)}😀${'z'.repeat(10)}.pdf`;
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['%PDF'], name, { type: 'application/pdf' })],
      },
    });
    const removeButton = await screen.findByRole('button', {
      name: 'Remove file',
    });
    const chipName = document.getElementById(
      removeButton.getAttribute('aria-describedby') ?? ''
    );
    expect(chipName?.textContent).toBe(`${'x'.repeat(24)}….pdf`);
  });
});
