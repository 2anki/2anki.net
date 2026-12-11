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

const mockUseUserLocals = vi.fn();
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

function setAccount(opts: { paying: boolean; throwawayAddress: boolean }) {
  mockUseUserLocals.mockReturnValue({
    data: {
      locals: { patreon: opts.paying, subscriptions: [] },
      user: { disposable_email: opts.throwawayAddress },
    },
  });
}

const THROWAWAY_REFUSAL = {
  message:
    "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.",
  code: 'disposable_email',
  used: 0,
  limit: 0,
};

const QUOTA_REFUSAL = {
  message:
    "Free plan is 5 photos per month. You've used 5. Paid plans include AI credits for more.",
  used: 5,
  limit: 5,
};

const HINT_TEXT =
  "Free photos aren't available on a throwaway email address; bought AI credits still work. Change your email to get free photos, or see the plans.";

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

function convertOnePhoto() {
  renderPage();
  const input = document.getElementById('photo-file-input') as HTMLInputElement;
  const photo = new File(['x'], 'note.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [photo] } });
  fireEvent.click(screen.getByText('Get cards'));
}

function subtitle(): HTMLElement {
  return screen.getByText(/Turn a photo of your notes, slides, or textbook/);
}

describe('PhotoToFlashcardsPage — throwaway email address', () => {
  beforeEach(() => {
    mockTrack.mockClear();
    setAccount({ paying: false, throwawayAddress: false });
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('before a photo is sent', () => {
    it('tells a free account on a throwaway address it has no free photos, with links out', () => {
      setAccount({ paying: false, throwawayAddress: true });

      renderPage();

      expect(subtitle().textContent).toContain(HINT_TEXT);
      expect(subtitle().textContent).not.toContain('Free plan: 5 photos');
      expect(
        screen.getByRole('link', { name: 'Change your email' })
      ).toHaveAttribute('href', '/account');
      expect(
        screen.getByRole('link', { name: 'see the plans' })
      ).toHaveAttribute('href', '/pricing/?from=photo');
    });

    it('keeps the free-plan line for an ordinary free account', () => {
      renderPage();

      expect(subtitle().textContent).toContain(
        'Free plan: 5 photos per month.'
      );
      expect(subtitle().textContent).not.toContain('throwaway');
    });

    it.each([
      ['loading', { data: undefined, isLoading: true }],
      ['failed to load', { data: undefined, isError: true }],
    ])(
      'shows neither line while user details are %s, so a flagged account never sees 5 free photos flash',
      (_state, locals) => {
        mockUseUserLocals.mockReturnValue(locals);

        renderPage();

        expect(subtitle().textContent).not.toContain('Free plan');
        expect(subtitle().textContent).not.toContain('throwaway');
      }
    );

    it('keeps the free-plan line for a session with no user', () => {
      mockUseUserLocals.mockReturnValue({ data: { locals: {} } });

      renderPage();

      expect(subtitle().textContent).toContain(
        'Free plan: 5 photos per month.'
      );
      expect(subtitle().textContent).not.toContain('throwaway');
    });

    it('shows a paying account neither line even if the flag arrives set', () => {
      setAccount({ paying: true, throwawayAddress: true });

      renderPage();

      expect(subtitle().textContent).not.toContain('Free plan');
      expect(subtitle().textContent).not.toContain('throwaway');
    });

    it('shows a paying account neither line', () => {
      setAccount({ paying: true, throwawayAddress: false });

      renderPage();

      expect(subtitle().textContent).not.toContain('Free plan');
      expect(subtitle().textContent).not.toContain('throwaway');
    });
  });

  describe('when the server refuses the photo', () => {
    it('names the throwaway address and links to the account page and the plans', async () => {
      respondWith(THROWAWAY_REFUSAL);

      convertOnePhoto();

      const notice = await screen.findByText(
        /Free photos aren't available on a throwaway email address\. /
      );
      expect(notice.textContent).toBe(
        "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
      );
      expect(screen.queryByText(/Free plan is 0 photos/)).toBeNull();
    });

    it('records no photo_quota_reached event, so the quota funnel counts only the monthly limit', async () => {
      respondWith(THROWAWAY_REFUSAL);

      convertOnePhoto();

      await screen.findByText(
        /Free photos aren't available on a throwaway email address\. /
      );
      expect(mockTrack).not.toHaveBeenCalledWith(
        'photo_quota_reached',
        expect.anything()
      );
    });

    it('keeps the ordinary monthly quota message and event for every other free account', async () => {
      respondWith(QUOTA_REFUSAL);

      convertOnePhoto();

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
});
