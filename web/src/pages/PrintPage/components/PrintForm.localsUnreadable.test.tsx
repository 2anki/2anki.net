import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import PrintForm from './PrintForm';

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: undefined,
    isError: true,
    refetch: vi.fn(),
  }),
}));

vi.mock('../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

function previewResponse(totalCards: number): Response {
  const body = {
    image: 'data:image/png;base64,AAA',
    totalCards,
    previewedCards: 3,
  };
  return {
    ok: true,
    status: 200,
    json: async () => body,
    clone() {
      return { json: async () => body };
    },
  } as unknown as Response;
}

const pickApkg = () => {
  const file = new File(['fake'], 'deck.apkg', {
    type: 'application/octet-stream',
  });
  const input = screen.getByLabelText(/Drop an Anki deck/i, {
    selector: 'input[type="file"]',
  }) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
};

describe('PrintForm when the user locals request fails', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test.each([
    [
      42,
      'Previewing is free, and your free PDF this month covers the whole deck.',
    ],
    [
      1500,
      'Previewing is free. Free PDFs cover up to 1000 cards, so get a day pass or a plan to print the whole deck.',
    ],
  ])(
    'still previews and shows the unknown-state lede for a %i-card deck',
    async (totalCards, lede) => {
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
        previewResponse(totalCards)
      );

      render(
        <MemoryRouter>
          <PrintForm />
        </MemoryRouter>
      );
      pickApkg();

      await waitFor(() => {
        expect(screen.getByText(lede)).toBeInTheDocument();
      });
      expect(screen.queryByText(/only pay/i)).toBeNull();
    }
  );
});
