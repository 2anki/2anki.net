import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import ruTools from '../../lib/i18n/locales/ru/tools.json';
import { prepareImageForVision } from '../../lib/image/prepareImageForVision';
import { ImageTooLargeToShrinkError } from '../../lib/image/ImageTooLargeToShrinkError';
import { PhotoToFlashcardsPage } from './PhotoToFlashcardsPage';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/image/prepareImageForVision', () => ({
  prepareImageForVision: vi.fn(),
}));

const mockUseUserLocals = vi.fn();
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

function renderPage() {
  return render(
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
}

function choosePhotoAndConvert() {
  const input = document.getElementById('photo-file-input') as HTMLInputElement;
  fireEvent.change(input, {
    target: {
      files: [new File(['x'], 'broken.png', { type: 'image/png' })],
    },
  });
  fireEvent.click(screen.getByText(ruTools.photo.getCards));
}

describe('PhotoToFlashcardsPage photo read errors in Russian', () => {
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

  it('shows the Russian read error when the browser cannot decode the photo', async () => {
    vi.mocked(prepareImageForVision).mockRejectedValueOnce(
      new Error('Could not read the image')
    );

    renderPage();
    choosePhotoAndConvert();

    expect(
      await screen.findByText(ruTools.photo.readError)
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Could not read the image')
    ).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the Russian too-large copy when the photo cannot be shrunk enough', async () => {
    vi.mocked(prepareImageForVision).mockRejectedValueOnce(
      new ImageTooLargeToShrinkError()
    );

    renderPage();
    choosePhotoAndConvert();

    expect(await screen.findByText(ruTools.photo.tooLarge)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
