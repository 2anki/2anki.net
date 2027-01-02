import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { track } from '../../lib/analytics/track';
import { getCardUsage } from '../../lib/backend/getCardUsage';
import { getSubscriptionStatus } from '../../lib/backend/getSubscriptionStatus';
import { AppShell } from './AppShell';
import { CARD_USAGE_QUERY_KEY } from '../../lib/hooks/useCardUsage';
import { Sidebar, type SidebarLocals } from './Sidebar';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/backend/getUserLocals', () => ({
  getUserLocals: vi.fn().mockResolvedValue({ user: { id: 42 }, locals: {} }),
}));

vi.mock('../../lib/backend/getCardUsage', () => ({
  getCardUsage: vi.fn(),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
}));

vi.mock('../../lib/backend/getAiCredits', () => ({
  getAiCredits: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    listContactMessages: vi.fn().mockResolvedValue([]),
    logout: vi.fn(),
  }),
}));

class VisibleIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
  disconnect() {}
  unobserve() {}
  takeRecords() {
    return [];
  }
}

function freeUsage(cardsUsed: number) {
  vi.mocked(getCardUsage).mockResolvedValue({
    cards_used: cardsUsed,
    cards_limit: 100,
    unlimited: false,
  });
}

function withClient(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>;
}

function renderSidebar(
  locals: SidebarLocals | null,
  onNavigate: () => void = () => {}
) {
  return render(
    withClient(
      <MemoryRouter initialEntries={['/upload']}>
        <Sidebar
          email="learner@example.com"
          locals={locals}
          features={{ kiUI: false, ops: false }}
          onNavigate={onNavigate}
        />
      </MemoryRouter>
    )
  );
}

const FREE: SidebarLocals = {
  patreon: false,
  subscriber: false,
  autoSyncActive: false,
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
  vi.mocked(track).mockClear();
  vi.mocked(getCardUsage).mockReset();
  freeUsage(23);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Sidebar plan card for a free user', () => {
  it('shows the free plan, the monthly card count and an Upgrade link to pricing', async () => {
    renderSidebar(FREE);

    const card = await screen.findByRole('region', { name: 'Your plan' });
    expect(within(card).getByText('Free plan')).toBeInTheDocument();
    expect(card).toHaveTextContent('23 / 100 cards this month');
    expect(within(card).getByRole('link', { name: 'Upgrade' })).toHaveAttribute(
      'href',
      '/pricing/?from=sidebar'
    );
  });

  it('records the click with the card count and closes the drawer', async () => {
    const onNavigate = vi.fn();
    renderSidebar(FREE, onNavigate);

    fireEvent.click(await screen.findByRole('link', { name: 'Upgrade' }));

    expect(track).toHaveBeenCalledWith('sidebar_upgrade_clicked', {
      cards_used: 23,
      cards_limit: 100,
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('records one impression once the card is in view', async () => {
    renderSidebar(FREE);

    await screen.findByRole('region', { name: 'Your plan' });

    const impressions = vi
      .mocked(track)
      .mock.calls.filter(([name]) => name === 'sidebar_upgrade_shown');
    expect(impressions).toEqual([
      ['sidebar_upgrade_shown', { cards_used: 23, cards_limit: 100 }],
    ]);
  });

  it.each([
    [23, 'room'],
    [80, 'near'],
    [100, 'limit'],
    [130, 'limit'],
  ])('at %i of 100 cards marks the card %s', async (cardsUsed, state) => {
    freeUsage(cardsUsed);
    renderSidebar(FREE);

    const card = await screen.findByRole('region', { name: 'Your plan' });
    expect(card).toHaveAttribute('data-usage', state);
  });

  it('renders no card when the usage request fails', async () => {
    vi.mocked(getCardUsage).mockResolvedValue(null);
    renderSidebar(FREE);

    await vi.waitFor(() => expect(getCardUsage).toHaveBeenCalled());
    await screen.findByRole('link', { name: 'Make flashcards' });
    expect(
      screen.queryByRole('region', { name: 'Your plan' })
    ).not.toBeInTheDocument();
    expect(track).not.toHaveBeenCalledWith(
      'sidebar_upgrade_shown',
      expect.anything()
    );
  });

  it('stays hidden while the server reports unlimited cards', async () => {
    vi.mocked(getCardUsage).mockResolvedValue({
      cards_used: 0,
      cards_limit: 100,
      unlimited: true,
    });
    renderSidebar(FREE);

    await vi.waitFor(() => expect(getCardUsage).toHaveBeenCalled());
    expect(
      screen.queryByRole('region', { name: 'Your plan' })
    ).not.toBeInTheDocument();
  });
});

describe('Sidebar plan card never reaches a paying user', () => {
  it.each<[string, SidebarLocals]>([
    ['a subscriber', { patreon: false, subscriber: true }],
    ['a lifetime (Patreon) user', { patreon: true, subscriber: false }],
    [
      'a pass holder',
      {
        patreon: false,
        subscriber: true,
        passKind: '7d',
        passExpiresAt: '2027-01-03T00:00:00.000Z',
      },
    ],
    [
      'an iOS in-app subscriber',
      {
        patreon: false,
        subscriber: true,
        passKind: 'unlimited',
        passExpiresAt: '2027-01-28T00:00:00.000Z',
      },
    ],
    [
      'an Auto Sync or comped user',
      { patreon: false, subscriber: false, autoSyncActive: true },
    ],
  ])('shows %s no plan card and no Upgrade link', async (_who, locals) => {
    renderSidebar(locals);

    await screen.findByRole('link', { name: 'Make flashcards' });
    expect(
      screen.queryByRole('region', { name: 'Your plan' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Upgrade' })
    ).not.toBeInTheDocument();
    expect(getCardUsage).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalledWith(
      'sidebar_upgrade_shown',
      expect.anything()
    );
  });
});

describe('Sidebar plan card after a failed renewal', () => {
  const lapsedLocals: SidebarLocals = {
    patreon: false,
    subscriber: false,
    subscriptionInfo: { email: 'payer@example.com' },
  };

  const stripeSubscription = (status: string) => ({
    id: 'sub_test',
    status,
    created: null,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    current_period_end: null,
    paused_until: null,
    cancellation_reason: null,
    plan: { amount: 799, currency: 'usd', interval: 'month' },
  });

  it.each(['past_due', 'unpaid'])(
    'shows no Upgrade card to a subscriber whose payment is %s',
    async (status) => {
      vi.mocked(getSubscriptionStatus).mockResolvedValue({
        subscriptions: [stripeSubscription(status)],
      });
      renderSidebar(lapsedLocals);

      await vi.waitFor(() => expect(getSubscriptionStatus).toHaveBeenCalled());
      await vi.waitFor(() => expect(getCardUsage).toHaveBeenCalled());
      await screen.findByRole('link', { name: 'Make flashcards' });
      expect(
        screen.queryByRole('region', { name: 'Your plan' })
      ).not.toBeInTheDocument();
      expect(track).not.toHaveBeenCalledWith(
        'sidebar_upgrade_shown',
        expect.anything()
      );
    }
  );

  it('keeps the Upgrade card when the old Stripe subscription is cancelled', async () => {
    vi.mocked(getSubscriptionStatus).mockResolvedValue({
      subscriptions: [],
    });
    renderSidebar(lapsedLocals);

    expect(
      await screen.findByRole('region', { name: 'Your plan' })
    ).toBeInTheDocument();
  });
});

describe('Sidebar plan card without an account', () => {
  it('renders no card when the session has no locals', () => {
    renderSidebar(null);

    expect(
      screen.queryByRole('region', { name: 'Your plan' })
    ).not.toBeInTheDocument();
    expect(getCardUsage).not.toHaveBeenCalled();
  });

  it('renders no card for a signed-out visitor', () => {
    render(
      withClient(
        <MemoryRouter initialEntries={['/upload']}>
          <AppShell
            isLoggedIn={false}
            email={null}
            locals={FREE}
            features={{ kiUI: false, ops: false }}
          >
            <div>page</div>
          </AppShell>
        </MemoryRouter>
      )
    );

    expect(
      screen.queryByRole('region', { name: 'Your plan' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Upgrade' })
    ).not.toBeInTheDocument();
  });
});

describe('Sidebar monthly allowance', () => {
  it.each(['free', 'Auto Sync', 'failed renewal'])(
    'refreshes an open %s tab with the account menu closed, dropping a late read from the previous month',
    async (kind) => {
      vi.useFakeTimers();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      try {
        vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
        const key = [...CARD_USAGE_QUERY_KEY, 42];
        const locals = {
          ...FREE,
          autoSyncActive: kind === 'Auto Sync',
          subscriptionInfo:
            kind === 'failed renewal'
              ? { email: 'learner@example.test' }
              : null,
        };
        const previous = {
          cards_used: kind === 'free' ? 80 : 100,
          cards_limit: 100,
          unlimited: false,
        };
        client.setQueryData(['userLocals'], { user: { id: 42 }, locals });
        client.setQueryData(key, previous);
        client.setQueryData(['aiGift', true], {
          state: 'closed',
          feedbackDue: false,
        });
        if (kind === 'failed renewal') {
          client.setQueryData(['stripeSubscriptions'], {
            subscriptions: [{ id: 'test', status: 'past_due' }],
          });
        }
        const stale = Promise.withResolvers<typeof previous>();
        const fresh = Promise.withResolvers<typeof previous>();
        vi.mocked(getCardUsage)
          .mockReturnValueOnce(stale.promise)
          .mockReturnValueOnce(fresh.promise);
        const view = render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/downloads']}>
              <AppShell
                isLoggedIn
                email="learner@example.test"
                locals={locals}
                features={{}}
              >
                <div>Content</div>
              </AppShell>
            </MemoryRouter>
          </QueryClientProvider>
        );
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        if (kind === 'free') {
          expect(
            screen.getByRole('region', { name: 'Your plan' })
          ).toHaveTextContent('80 / 100');
        } else {
          expect(
            screen.queryByRole('region', { name: 'Your plan' })
          ).not.toBeInTheDocument();
        }
        await act(async () => {
          await vi.advanceTimersByTimeAsync(31 * 86400000 - 1000);
        });
        expect(getCardUsage).not.toHaveBeenCalled();
        const oldRead = client.refetchQueries({ queryKey: key });
        expect(getCardUsage).toHaveBeenCalledTimes(1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1010);
        });
        expect(getCardUsage).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByRole('button', { name: /^Account menu/ }));
        const menu = screen.getByRole('dialog', { name: /^Account menu/ });
        expect(screen.queryByText(/cards this month/)).not.toBeInTheDocument();
        expect(
          screen.queryByRole('link', { name: /Upgrade/ })
        ).not.toBeInTheDocument();
        expect(
          screen.queryByTestId('avatar-balance-ring')
        ).not.toBeInTheDocument();
        await act(async () => {
          fresh.resolve({ ...previous, cards_used: 0 });
          await vi.advanceTimersByTimeAsync(10);
          stale.resolve(previous);
          await oldRead;
          await vi.advanceTimersByTimeAsync(10);
        });
        if (kind === 'free') {
          expect(
            screen.getByRole('region', { name: 'Your plan' })
          ).toHaveTextContent('0 / 100');
        }
        expect(menu).toHaveTextContent('0 / 100 cards this month');
        expect(within(menu).getByText(/^Resets /)).toHaveAttribute(
          'datetime',
          '2027-03-01T00:00:00.000Z'
        );
        view.unmount();
      } finally {
        client.clear();
        vi.useRealTimers();
      }
    }
  );

  it('uses the next UTC month boundary in the local time zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-31T23:59:30Z'));
      freeUsage(80);
      renderSidebar(FREE);
      const card = await screen.findByRole('region', { name: 'Your plan' });
      const label = within(card).getByText(/^Resets /);
      expect(label).toHaveAttribute('datetime', '2027-01-01T00:00:00.000Z');
      expect(label.textContent).toContain(
        new Date('2027-01-01T00:00:00Z').toLocaleString('en', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })
      );
      expect(within(card).getByText('Cards left this month')).toBeVisible();
      expect(within(card).getByText('20')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([100, 130])(
    'explains why there are no more cards at %i',
    async (used) => {
      freeUsage(used);
      renderSidebar(FREE);
      const card = await screen.findByRole('region', { name: 'Your plan' });
      expect(within(card).getByText('Monthly limit reached')).toBeVisible();
      expect(
        within(card).getByRole('link', { name: 'Upgrade for unlimited cards' })
      ).toHaveAttribute('href', '/pricing/?from=sidebar');
      expect(within(card).getByText(/^Resets /)).toBeVisible();
      expect(
        within(card).queryByText('Cards left this month')
      ).not.toBeInTheDocument();
    }
  );
});
