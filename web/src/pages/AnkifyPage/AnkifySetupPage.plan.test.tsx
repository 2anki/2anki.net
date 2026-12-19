import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import AnkifySetupPage from './AnkifySetupPage';
import { Backend } from '../../lib/backend/Backend';

vi.mock('../../lib/backend/getUserLocals', () => ({
  getUserLocals: vi.fn(),
}));

const track = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => track(...args),
}));

import { getUserLocals } from '../../lib/backend/getUserLocals';

const localsWith = (
  autoSyncActive: boolean | undefined,
  planSource?: 'stripe' | 'apple' | 'lifetime' | null
) =>
  ({
    user: { id: 7, email: 'learner@example.com' },
    locals: {
      owner: 42,
      patreon: false,
      subscriber: false,
      subscriptionInfo: { active: false, email: '', linked_email: '' },
      planSource,
    },
    linked_email: '',
    autoSyncActive,
  }) as never;

const makeBackend = (overrides: Partial<Backend> = {}): Backend =>
  ({
    listAnkifyClients: vi.fn(async () => []),
    provisionAnkifyClient: vi.fn(),
    respinAnkifyClient: vi.fn(),
    reissueAnkifySessionUrl: vi.fn(),
    checkAnkifyActiveClientReady: vi.fn(async () => ({ ready: false })),
    checkAnkifyAnkiWebStatus: vi.fn(async () => ({ status: 'unlinked' })),
    ...overrides,
  }) as unknown as Backend;

const renderSetup = (
  backend: Backend,
  opts: { path?: string; retries?: boolean } = {}
) => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: opts.retries ? { retry: 3, retryDelay: 0 } : { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[opts.path ?? '/ankify/setup']}>
        <Routes>
          <Route
            path="/ankify/setup"
            element={<AnkifySetupPage backend={backend} />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('AnkifySetupPage plan panel', () => {
  beforeEach(() => {
    track.mockReset();
    vi.mocked(getUserLocals).mockReset();
  });

  test('shows the Auto Sync plan panel when the user lacks Auto Sync', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(false));

    renderSetup(makeBackend());

    expect(
      await screen.findByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /convert a notion page instead/i })
    ).toHaveAttribute('href', '/notion');
    expect(
      screen.queryByRole('button', { name: /start anki/i })
    ).not.toBeInTheDocument();
  });

  test.each([
    ['a free account', null],
    ['a Stripe subscriber', 'stripe' as const],
    ['an Apple subscriber', 'apple' as const],
  ])(
    'never sends %s without access towards a checkout',
    async (_who, planSource) => {
      vi.mocked(getUserLocals).mockResolvedValue(localsWith(false, planSource));

      renderSetup(makeBackend());

      await screen.findByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      });
      const hrefs = screen
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));
      expect(hrefs).toEqual(['/notion']);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    }
  );

  test('fires ankify_plan_required_viewed once when the panel renders', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(false));

    renderSetup(makeBackend());

    await screen.findByRole('heading', {
      name: /auto sync isn't on sale right now/i,
    });
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('ankify_plan_required_viewed')
    );
    expect(track).toHaveBeenCalledTimes(1);
  });

  test('shows the normal setup flow when Auto Sync is active', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(true));

    renderSetup(makeBackend());

    expect(
      await screen.findByRole('button', { name: /start anki/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      })
    ).not.toBeInTheDocument();
    expect(track).not.toHaveBeenCalledWith('ankify_plan_required_viewed');
  });

  test('a 403 from the clients list shows the panel without retrying', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(false));
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    const listAnkifyClients = vi.fn(async () => {
      throw forbidden;
    });
    const backend = makeBackend({ listAnkifyClients });

    renderSetup(backend, { retries: true });

    expect(
      await screen.findByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      })
    ).toBeInTheDocument();
    expect(listAnkifyClients).toHaveBeenCalledTimes(1);
  });

  test('retries a 500 from the clients list', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(true));
    const serverError = Object.assign(new Error('Server error'), {
      status: 500,
    });
    const listAnkifyClients = vi.fn(async () => {
      throw serverError;
    });
    const backend = makeBackend({ listAnkifyClients });

    renderSetup(backend, { retries: true });

    await waitFor(() => expect(listAnkifyClients).toHaveBeenCalledTimes(4));
  });

  test('a stale checkout=success link without access shows the panel', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(false));

    renderSetup(makeBackend(), {
      path: '/ankify/setup?checkout=success&session_id=cs_auto',
    });

    expect(
      await screen.findByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      })
    ).toBeInTheDocument();
  });

  test('a 403 on provisioning swaps the generic error for the plan panel', async () => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(undefined));
    const forbidden = Object.assign(new Error('Forbidden'), { status: 403 });
    const backend = makeBackend({
      provisionAnkifyClient: vi.fn(async () => {
        throw forbidden;
      }),
    });

    renderSetup(backend);

    const start = await screen.findByRole('button', { name: /start anki/i });
    start.click();

    expect(
      await screen.findByRole('heading', {
        name: /auto sync isn't on sale right now/i,
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/anki couldn't start\. try again/i)
    ).not.toBeInTheDocument();
  });
});

describe('AnkifySetupPage with a stale checkout return link', () => {
  beforeEach(() => {
    vi.mocked(getUserLocals).mockReset();
  });

  test.each([
    '/ankify/setup?checkout=success&session_id=cs_auto',
    '/ankify/setup',
  ])('never looks for a saved deck on %s', async (path) => {
    vi.mocked(getUserLocals).mockResolvedValue(localsWith(true));
    const getHeldDeck = vi.fn(async () => ({
      cardCount: 0,
      cardsHeldBack: 40,
    }));
    const claimHeldDeck = vi.fn();

    renderSetup(makeBackend({ getHeldDeck, claimHeldDeck }), { path });

    await screen.findByRole('button', { name: /start anki/i });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(getHeldDeck).not.toHaveBeenCalled();
    expect(claimHeldDeck).not.toHaveBeenCalled();
  });
});
