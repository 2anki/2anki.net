import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { track } from '../../lib/analytics/track';
import { getCardUsage } from '../../lib/backend/getCardUsage';
import { getSubscriptionStatus } from '../../lib/backend/getSubscriptionStatus';
import { AppShell } from './AppShell';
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
