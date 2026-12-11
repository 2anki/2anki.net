import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n, { SUPPORTED_LANGUAGES } from '../../lib/i18n';
import PricingPage from './PricingPage';
import { track } from '../../lib/analytics/track';
import { FALLBACK_PASS_PRICES } from './payment.links';
import type { PricingOrder } from '../../lib/hooks/usePricingOrderVariant';
import type { PricingEntitlement } from './components/OwnedPlanNotice';

const mockStartPassCheckout = vi.fn();
const mockStartUnlimitedCheckout = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    startPassCheckout: mockStartPassCheckout,
    startUnlimitedCheckout: mockStartUnlimitedCheckout,
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  }),
}));

const mockGetPassPricing = vi.fn<
  () => Promise<{ passes: Record<string, { display: string }> }>
>(() => Promise.resolve({ passes: {} }));

vi.mock('../../lib/backend/getPassPricing', () => ({
  getPassPricing: () => mockGetPassPricing(),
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

vi.mock('../../components/TopMessage/TopMessage', () => ({
  default: () => null,
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

const mockUseCardUsage = vi.fn();

vi.mock('../../lib/hooks/useCardUsage', () => ({
  useCardUsage: () => mockUseCardUsage(),
}));

const { mockPricingVariant } = vi.hoisted(() => ({
  mockPricingVariant: { current: 'sellers-first' as PricingOrder },
}));

vi.mock('../../lib/hooks/usePricingOrderVariant', () => ({
  usePricingOrderVariant: () => mockPricingVariant.current,
}));

const FREE: PricingEntitlement = { subscriber: false, patreon: false };

const PASSES = [
  { label: 'Day Pass', kind: '24h', plan: 'day_pass' },
  { label: 'Week Pass', kind: '7d', plan: 'week_pass' },
  { label: 'Semester Pass', kind: '120d', plan: 'semester_pass' },
] as const;

const SELLERS_ORDER = ['Semester Pass', 'Pro', 'Day Pass', 'Week Pass'];
const PLAN_NAMES = new Set(SELLERS_ORDER);

function renderAt(
  path: string,
  isLoggedIn: boolean,
  entitlement: PricingEntitlement | undefined = undefined
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <PricingPage isLoggedIn={isLoggedIn} entitlement={entitlement} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function planNames() {
  return screen
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent ?? '')
    .filter((name) => PLAN_NAMES.has(name));
}

function connectorArgs() {
  return mockPricingVariant.current === 'mcp-day-first' ? [{}] : [];
}

async function expectTheSamePassCheckout() {
  const variant = mockPricingVariant.current;
  expect(track).toHaveBeenCalledWith(
    'paywall_shown',
    expect.objectContaining({ surface: 'pricing_page', variant })
  );
  for (const { label, kind, plan } of PASSES) {
    fireEvent.click(
      screen.getByRole('button', {
        name: `Get ${label} · ${FALLBACK_PASS_PRICES[kind]}`,
      })
    );
    expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'pricing_page',
      plan,
      variant,
    });
    await waitFor(() =>
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        kind,
        variant,
        'pricing_page',
        ...connectorArgs()
      )
    );
  }
}

async function expectTheSamePlansAndCheckout() {
  const variant = mockPricingVariant.current;
  await expectTheSamePassCheckout();
  fireEvent.click(
    screen.getByRole('button', { name: 'Get Pro — billed monthly' })
  );
  expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
    surface: 'pricing_page',
    plan: 'unlimited',
    variant,
  });
  await waitFor(() =>
    expect(mockStartUnlimitedCheckout).toHaveBeenCalledWith(
      'month',
      variant,
      'pricing_page',
      false,
      ...connectorArgs()
    )
  );
}

beforeEach(() => {
  vi.mocked(track).mockClear();
  mockStartPassCheckout.mockReset();
  mockStartUnlimitedCheckout.mockReset();
  mockStartPassCheckout.mockResolvedValue({ status: 'error' });
  mockStartUnlimitedCheckout.mockResolvedValue({ status: 'error' });
  mockGetPassPricing.mockImplementation(() => Promise.resolve({ passes: {} }));
  mockUseCardUsage.mockReturnValue(null);
  mockPricingVariant.current = 'sellers-first';
});

describe('PricingPage from an in-app entry point', () => {
  it.each(['avatar', 'photo-mcq', 'recovery'])(
    'shows a signed-in ?from=%s visitor the context banner and the same plans',
    async (from) => {
      renderAt(`/pricing?from=${from}`, true, FREE);
      expect(screen.getByRole('status')).toHaveTextContent(
        i18n.t('pricing.contextBanner')
      );
      expect(planNames()).toEqual(SELLERS_ORDER);
      await expectTheSamePlansAndCheckout();
    }
  );

  it('shows a signed-out ?from= visitor no context banner', () => {
    renderAt('/pricing?from=avatar', false);
    expect(
      screen.queryByText(i18n.t('pricing.contextBanner'))
    ).not.toBeInTheDocument();
    expect(planNames()).toEqual(SELLERS_ORDER);
  });
});

describe('PricingPage for a throwaway-email account', () => {
  it('shows the free plans and checkout, with the quota it has left', async () => {
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    renderAt('/pricing', true, FREE);
    expect(track).toHaveBeenCalledWith('paywall_shown', {
      surface: 'pricing_page',
      quota_remaining: 0,
      variant: 'sellers-first',
    });
    expect(planNames()).toEqual(SELLERS_ORDER);
    await expectTheSamePlansAndCheckout();
  });
});

describe('PricingPage for a gifted account', () => {
  it('shows an account holding AI gift credits the free plans and checkout', async () => {
    renderAt('/pricing', true, FREE);
    expect(planNames()).toEqual(SELLERS_ORDER);
    await expectTheSamePlansAndCheckout();
  });
});

describe('PricingPage for a signed-out visitor', () => {
  it.each(['sellers-first', 'mcp-day-first'] as const)(
    'keeps the %s plans and pass checkout calls',
    async (variant) => {
      mockPricingVariant.current = variant;
      renderAt('/pricing', false);
      await expectTheSamePassCheckout();
      expect(mockStartUnlimitedCheckout).not.toHaveBeenCalled();
    }
  );
});

describe('PricingPage pass prices', () => {
  it.each(['sellers-first', 'mcp-day-first'] as const)(
    'labels each %s pass button with the live price',
    async (variant) => {
      mockPricingVariant.current = variant;
      mockGetPassPricing.mockResolvedValue({
        passes: {
          '24h': { display: '€5' },
          '7d': { display: '€11' },
          '120d': { display: '€27' },
        },
      });
      renderAt('/pricing', false);
      expect(
        await screen.findByRole('button', { name: 'Get Day Pass · €5' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Get Week Pass · €11' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Get Semester Pass · €27' })
      ).toBeInTheDocument();
    }
  );

  it('keeps the fallback pass prices', () => {
    expect(FALLBACK_PASS_PRICES).toEqual({
      '24h': '$6',
      '7d': '$12',
      '120d': '$29',
    });
  });
});

describe.each([
  [
    'an iPhone',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  ],
  [
    'an iPad',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
  ],
])('PricingPage on %s', (_device, userAgent) => {
  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 5,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'maxTouchPoints', {
      value: 0,
      configurable: true,
    });
  });

  it('keeps the web plans and checkout and shows no App Store hand-off', async () => {
    renderAt('/pricing', true, FREE);
    expect(
      document.querySelector('a[href*="apps.apple.com"]')
    ).not.toBeInTheDocument();
    expect(planNames()).toEqual(SELLERS_ORDER);
    await expectTheSamePlansAndCheckout();
  });
});

const PRICING_KEYS = [
  'pricing.title',
  'pricing.socialProof',
  'pricing.contextBanner',
];

describe.each(SUPPORTED_LANGUAGES)('PricingPage in %s', (language) => {
  beforeEach(async () => {
    await i18n.changeLanguage(language);
    await i18n.loadNamespaces('common');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(PRICING_KEYS)('has its own %s string', (key) => {
    expect(i18n.getResource(language, 'common', key)).toEqual(
      expect.any(String)
    );
  });

  it('renders the heading and every plan from that locale', () => {
    renderAt('/pricing', false);
    expect(
      screen.getByRole('heading', { level: 1, name: i18n.t('pricing.title') })
    ).toBeInTheDocument();
    expect(planNames()).toEqual(SELLERS_ORDER);
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.textContent?.includes(' · '))
    ).toHaveLength(3);
  });
});
