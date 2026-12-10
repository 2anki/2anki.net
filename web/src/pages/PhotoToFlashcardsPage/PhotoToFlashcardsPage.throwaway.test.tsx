import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PhotoToFlashcardsPage } from './PhotoToFlashcardsPage';

const mockTrack = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

vi.mock('../../lib/image/prepareImageForVision', () => ({
  prepareImageForVision: vi.fn(async () => ({
    base64: 'YWJjMTIz',
    mediaType: 'image/jpeg',
    width: 800,
    height: 600,
  })),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { patreon: false, subscriptions: [] } },
  }),
}));

const THROWAWAY_REFUSAL = {
  message:
    "Free photos aren't available on a throwaway email address. Change your email address to get them, or see the plans.",
  code: 'disposable_email',
};

const QUOTA_REFUSAL = {
  message:
    "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more.",
  used: 5,
  limit: 5,
};

function respondWith(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })
    )
  );
}

async function convertOnePhoto() {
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
  const input = document.getElementById('photo-file-input') as HTMLInputElement;
  const photo = new File(['x'], 'note.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [photo] } });
  fireEvent.click(screen.getByText('Get cards'));
}

describe('PhotoToFlashcardsPage — refused for a throwaway email address', () => {
  beforeEach(() => {
    mockTrack.mockClear();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the throwaway address and links to the account page and the plans', async () => {
    respondWith(THROWAWAY_REFUSAL);

    await convertOnePhoto();

    const notice = await screen.findByText(
      /Free photos aren't available on a throwaway email address\./
    );
    expect(notice.textContent).toBe(
      "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
    );
    expect(
      screen.getByRole('link', { name: 'Change your email' })
    ).toHaveAttribute('href', '/account');
    expect(screen.getByRole('link', { name: 'see the plans' })).toHaveAttribute(
      'href',
      '/pricing?from=photo-disposable-email'
    );
    expect(screen.queryByText(/Free plan is 5 photos per month/)).toBeNull();
  });

  it('records the refusal as a quota stop marked as a throwaway address', async () => {
    respondWith(THROWAWAY_REFUSAL);

    await convertOnePhoto();

    await screen.findByText(/throwaway email address/);
    expect(mockTrack).toHaveBeenCalledWith('photo_quota_reached', {
      used: 0,
      limit: 0,
      disposable_address: true,
    });
  });

  it('keeps the ordinary monthly quota message and event for every other free account', async () => {
    respondWith(QUOTA_REFUSAL);

    await convertOnePhoto();

    await waitFor(() => {
      expect(
        screen.getByText(
          'Free plan is 5 photos per month. Paid plans include AI credits for more.'
        )
      ).toBeInTheDocument();
    });
    expect(mockTrack).toHaveBeenCalledWith('photo_quota_reached', {
      used: 5,
      limit: 5,
    });
    expect(screen.queryByText(/throwaway/)).toBeNull();
  });
});
