import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(() => ({
    data: undefined,
    isLoading: true,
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

const FILE_NAME = 'Qzx synthetic upload.pdf';

describe('ChatPanel on the upload page before account data loads', () => {
  it('puts no attached file name in an aria-label, title, alt or placeholder', async () => {
    render(
      <MemoryRouter>
        <ChatPanel initialPrompt="Make cards from my upload" cameFromUpload />
      </MemoryRouter>
    );
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['%PDF'], FILE_NAME, { type: 'application/pdf' })],
      },
    });

    await screen.findByRole('button', {
      name: 'Remove file',
      description: FILE_NAME,
    });
    expect(
      document.querySelectorAll(
        ['aria-label', 'title', 'alt', 'placeholder']
          .map((attribute) => `[${attribute}*="Qzx synthetic"]`)
          .join(', ')
      )
    ).toHaveLength(0);
  });
});
