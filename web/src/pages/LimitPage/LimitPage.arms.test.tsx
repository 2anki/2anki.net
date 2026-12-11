import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { LimitPage } from './LimitPage';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { track } from '../../lib/analytics/track';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

const mockStartPassCheckout = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: mockStartPassCheckout,
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../lib/backend/getPassPricing', () => ({
  getPassPricing: () => Promise.resolve({ passes: {} }),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

const mockStartUnlimitedUpgrade = vi.fn();

vi.mock('../../lib/backend/startUnlimitedUpgrade', () => ({
  startUnlimitedUpgrade: (...args: unknown[]) =>
    mockStartUnlimitedUpgrade(...args),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
}));

const mockedUseUserLocals = vi.mocked(useUserLocals);

function signedIn(limitWallPassFirst: boolean) {
  mockedUseUserLocals.mockReturnValue({
    data: {
      user: { id: 1, email: 'test@example.com' },
      features: { limitWallPassFirst },
    },
    isLoading: false,
  } as ReturnType<typeof useUserLocals>);
}

function renderPage(path = '/limit') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <LimitPage />
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>
  );
}

const PASS_NAMES = new Set(['Day Pass', 'Week Pass', 'Semester Pass']);

function passCards() {
  return screen
    .getAllByRole('heading', { level: 3 })
    .filter((heading) => PASS_NAMES.has(heading.textContent ?? ''))
    .map((heading) => {
      const card = heading.parentElement?.parentElement;
      if (card == null) throw new Error('pass card not found');
      return { name: heading.textContent ?? '', card };
    });
}

function follows(first: Element, second: Element) {
  return Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING
  );
}

const PASSES = [
  { name: /^Get Day Pass · /, kind: '24h', plan: 'day_pass', click: 'day' },
  { name: /^Get Week Pass · /, kind: '7d', plan: 'week_pass', click: 'week' },
  {
    name: /^Get Semester Pass · /,
    kind: '120d',
    plan: 'semester_pass',
    click: 'semester',
  },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mockStartPassCheckout.mockResolvedValue({ status: 'error' });
});

describe.each([
  {
    arm: 'limit_wall_pass_first off',
    passFirst: false,
    order: ['Day Pass', 'Week Pass', 'Semester Pass'],
    featured: 'Day Pass',
  },
  {
    arm: 'limit_wall_pass_first on',
    passFirst: true,
    order: ['Semester Pass', 'Week Pass', 'Day Pass'],
    featured: 'Semester Pass',
  },
])('Signed-in limit wall, $arm', ({ passFirst, order, featured }) => {
  beforeEach(() => {
    signedIn(passFirst);
  });

  it('keeps the pass order', () => {
    renderPage();
    expect(passCards().map(({ name }) => name)).toEqual(order);
  });

  it('features one pass and keeps every buy button filled', () => {
    renderPage();
    const cards = passCards();
    expect(
      cards
        .filter(({ card }) => card.className.includes('cardPro'))
        .map(({ name }) => name)
    ).toEqual([featured]);
    const outlined = cards.filter(({ card }) => {
      const button = card.querySelector('button');
      return (button?.className ?? '').includes('cardButtonOutline');
    });
    expect(outlined).toEqual([]);
  });

  it('reports paywall_shown once for the wall', () => {
    renderPage();
    expect(track).toHaveBeenCalledWith('paywall_shown', {
      surface: 'limit-wall',
    });
    expect(
      vi.mocked(track).mock.calls.filter(([name]) => name === 'paywall_shown')
    ).toHaveLength(1);
  });

  it.each(PASSES)(
    'sends a $plan click to the same events and checkout',
    async ({ name, kind, plan, click }) => {
      renderPage();
      fireEvent.click(screen.getByRole('button', { name }));
      expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'limit-wall',
        plan,
      });
      expect(track).toHaveBeenCalledWith('paywall_pass_clicked', {
        surface: 'limit-wall',
        plan: click,
      });
      await waitFor(() =>
        expect(mockStartPassCheckout).toHaveBeenCalledWith(
          kind,
          undefined,
          'limit-wall'
        )
      );
    }
  );

  it('keeps the Pro link and its checkout', () => {
    renderPage();
    const upgrade = screen.getByRole('link', { name: 'Upgrade to Pro' });
    expect(upgrade.getAttribute('href')).toBe('/pricing?source=limit-wall');
    fireEvent.click(upgrade);
    expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'limit-wall',
      plan: 'unlimited',
    });
    expect(mockStartUnlimitedUpgrade).toHaveBeenCalledWith('limit-wall');
  });

  it('keeps the back link after every offer', () => {
    renderPage();
    const back = screen.getByRole('link', { name: 'Back to upload' });
    expect(back.getAttribute('href')).toBe('/upload');
    expect(
      follows(screen.getByRole('link', { name: 'Upgrade to Pro' }), back)
    ).toBe(true);
  });
});

describe('Signed-in limit wall usage meter', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    signedIn(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the cards used against the limit when the refusal carried them', () => {
    renderPage('/limit?kind=card_count&used=80&limit=100&reset_on=2027-01-01');
    const figures = screen.getByText('80 / 100');
    expect(figures.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('shows no meter without the counts', () => {
    renderPage();
    expect(screen.queryByText(/^\d+ \/ \d+$/)).toBeNull();
  });
});
