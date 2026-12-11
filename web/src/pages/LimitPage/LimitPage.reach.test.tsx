import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import i18n, { SUPPORTED_LANGUAGES } from '../../lib/i18n';
import { LimitPage } from './LimitPage';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { track } from '../../lib/analytics/track';
import { FALLBACK_PASS_PRICES } from '../PricingPage/payment.links';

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

vi.mock('../../lib/backend/aiGift', () => ({
  getAiGift: vi.fn().mockResolvedValue({
    state: 'claimed',
    credits: 80,
    hasCredits: true,
    expiresAt: '2026-12-17T00:00:00.000Z',
    feedbackDue: false,
  }),
}));

const mockedUseUserLocals = vi.mocked(useUserLocals);

const FUTURE = '2999-01-01T00:00:00.000Z';
const RESET_ON = '2027-01-01';

function signedInAs(
  locals: Record<string, unknown> | undefined,
  user: Record<string, unknown> = {}
) {
  mockedUseUserLocals.mockReturnValue({
    data: {
      user: { id: 1, email: 'test@example.com', ...user },
      features: { limitWallPassFirst: false },
      locals,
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

const PASSES = [
  { label: 'Day Pass', kind: '24h', plan: 'day_pass', click: 'day' },
  { label: 'Week Pass', kind: '7d', plan: 'week_pass', click: 'week' },
  {
    label: 'Semester Pass',
    kind: '120d',
    plan: 'semester_pass',
    click: 'semester',
  },
] as const;

async function expectTheSameWallCheckout() {
  expect(track).toHaveBeenCalledWith('paywall_shown', {
    surface: 'limit-wall',
  });
  for (const { label, kind, plan, click } of PASSES) {
    fireEvent.click(
      screen.getByRole('button', {
        name: `Get ${label} · ${FALLBACK_PASS_PRICES[kind]}`,
      })
    );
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
  const upgrade = screen.getByRole('link', { name: 'Upgrade to Pro' });
  expect(upgrade.getAttribute('href')).toBe('/pricing?source=limit-wall');
  fireEvent.click(upgrade);
  expect(mockStartUnlimitedUpgrade).toHaveBeenCalledWith('limit-wall');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockStartPassCheckout.mockResolvedValue({ status: 'error' });
});

describe('Limit wall opened directly by an account that already has a plan', () => {
  it.each([
    ['a paying Pro subscriber', { subscriber: true, planSource: 'stripe' }],
    [
      'a pass holder',
      {
        subscriber: true,
        planSource: 'stripe',
        passKind: '7d',
        passExpiresAt: FUTURE,
      },
    ],
    [
      'an Auto Sync subscriber',
      { subscriber: true, planSource: 'stripe', passKind: null },
    ],
    ['a comp Auto Sync holder', { subscriber: false, patreon: false }],
    ['a lifetime holder', { patreon: true, planSource: 'lifetime' }],
    ['an Apple subscriber', { subscriber: true, planSource: 'apple' }],
  ])(
    'shows %s the same wall, prices and checkout calls',
    async (_who, locals) => {
      signedInAs(locals);
      renderPage();
      await expectTheSameWallCheckout();
    }
  );
});

describe('Limit wall for a free account over the limit, with both wall flags off', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    signedInAs({ subscriber: false, patreon: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['at the limit', 100, '100 / 100', '100%'],
    ['past the limit, with the bar held full', 140, '140 / 100', '100%'],
  ])(
    'shows the meter %s under the monthly-limit heading',
    (_state, used, figures, width) => {
      renderPage(
        `/limit?kind=card_count&used=${used}&limit=100&reset_on=${RESET_ON}`
      );
      const meterFigures = screen.getByText(figures);
      const fill = meterFigures.parentElement?.querySelector(
        'span:last-child > span'
      ) as HTMLElement | null;
      expect(fill?.style.width).toBe(width);
      expect(
        screen.getByRole('heading', {
          level: 1,
          name: "You've reached your monthly limit",
        })
      ).toBeInTheDocument();
    }
  );

  it('says the deck would go past the limit when cards are left this month', () => {
    renderPage(`/limit?kind=card_count&used=80&limit=100&reset_on=${RESET_ON}`);
    expect(screen.getByText('80 / 100')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        level: 1,
        name: "You've reached your monthly limit",
      })
    ).toBeNull();
  });

  it('keeps the checkout calls for a meter past the limit', async () => {
    renderPage(
      `/limit?kind=card_count&used=140&limit=100&reset_on=${RESET_ON}`
    );
    await expectTheSameWallCheckout();
  });

  it('keeps the checkout calls on the Notion connector entry', async () => {
    renderPage('/limit?ref=notion-limit-wall');
    await expectTheSameWallCheckout();
  });
});

describe('Limit wall for a throwaway-email account', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    signedInAs(undefined, { disposable_email: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the meter and the cap heading when the deck cap stopped it', async () => {
    renderPage(
      `/limit?kind=card_count&used=30&limit=100&reset_on=${RESET_ON}&deck_cap=21`
    );
    expect(screen.getByText('30 / 100')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'That is more cards than a throwaway email address can convert at once',
      })
    ).toBeInTheDocument();
    await expectTheSameWallCheckout();
  });
});

describe('Limit wall for a gifted account', () => {
  it('shows an account holding AI gift credits the free wall and checkout', async () => {
    signedInAs({ subscriber: false, patreon: false });
    renderPage();
    await expectTheSameWallCheckout();
  });
});

describe.each([
  [
    'an iPhone',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    5,
  ],
  [
    'an iPad',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
    5,
  ],
])('Limit wall on %s', (_device, userAgent, touchPoints) => {
  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: touchPoints,
      configurable: true,
    });
    signedInAs({ subscriber: false, patreon: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      configurable: true,
    });
  });

  it('keeps the web checkout and shows no App Store hand-off', async () => {
    renderPage();
    expect(
      document.querySelector('a[href*="apps.apple.com"]')
    ).not.toBeInTheDocument();
    await expectTheSameWallCheckout();
  });
});

const WALL_KEYS = [
  'limit.headline',
  'limit.subheading',
  'limit.payOnce',
  'limit.passIncludes',
  'limit.proLineNoPrice',
  'limit.upgradeToUnlimited',
  'limit.backToUpload',
  'limit.anonHeading',
];

describe.each(SUPPORTED_LANGUAGES)('Limit wall in %s', (language) => {
  beforeEach(async () => {
    await i18n.changeLanguage(language);
    await i18n.loadNamespaces('accountx');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(WALL_KEYS)('has its own %s string', (key) => {
    expect(i18n.getResource(language, 'accountx', key)).toEqual(
      expect.any(String)
    );
  });

  it('renders the signed-in wall from that locale', () => {
    signedInAs({ subscriber: false, patreon: false });
    renderPage();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: i18n.t('accountx:limit.headline'),
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: i18n.t('accountx:limit.payOnce'),
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: i18n.t('accountx:limit.backToUpload') })
    ).toHaveAttribute('href', '/upload');
    expect(
      screen.getByRole('link', {
        name: i18n.t('accountx:limit.upgradeToUnlimited'),
      })
    ).toHaveAttribute('href', '/pricing?source=limit-wall');
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.textContent?.includes(' · '))
    ).toHaveLength(3);
  });

  it('renders the signed-out wall from that locale', () => {
    mockedUseUserLocals.mockReturnValue({
      data: { features: {} },
      isLoading: false,
    } as ReturnType<typeof useUserLocals>);
    renderPage('/limit?kind=anonymous');
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: i18n.t('accountx:limit.anonHeading'),
      })
    ).toBeInTheDocument();
  });
});
