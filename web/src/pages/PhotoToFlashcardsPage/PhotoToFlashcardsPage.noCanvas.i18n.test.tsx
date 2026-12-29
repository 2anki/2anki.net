import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import ruTools from '../../lib/i18n/locales/ru/tools.json';
import { prepareImageForVision } from '../../lib/image/prepareImageForVision';
import { PhotoToFlashcardsPage } from './PhotoToFlashcardsPage';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

// jsdom has no canvas, so the browser-edge wrapper is stubbed here.
vi.mock('../../lib/image/prepareImageForVision', () => ({
  prepareImageForVision: vi.fn(),
}));

const mockUseUserLocals = vi.fn();
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

describe('PhotoToFlashcardsPage in a browser with no canvas, in Russian', () => {
  const fetchMock = vi.fn();

  beforeEach(async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: {
          email: 'test@example.com',
          patreon: true,
          subscriptions: [],
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
      revokeObjectURL: vi.fn(),
    });
    await i18n.changeLanguage('ru');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    await i18n.changeLanguage('en');
  });

  it('shows the Russian read error instead of the English canvas message', async () => {
    vi.mocked(prepareImageForVision).mockRejectedValueOnce(
      new Error('Canvas is not supported in this browser')
    );

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <PhotoToFlashcardsPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const input = document.getElementById(
      'photo-file-input'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['x'], 'photo.png', { type: 'image/png' })],
      },
    });
    fireEvent.click(screen.getByText(ruTools.photo.getCards));

    expect(
      await screen.findByText(ruTools.photo.readError)
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Canvas is not supported in this browser')
    ).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
