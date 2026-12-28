import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import PricingPage from './PricingPage';
import { getSubscriptionStatus } from '../../lib/backend/getSubscriptionStatus';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';

const mockStartPassCheckout = vi.fn();
const mockStartUnlimitedCheckout = vi.fn();
const mockGetCheckoutPrices = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    startPassCheckout: mockStartPassCheckout,
    startUnlimitedCheckout: mockStartUnlimitedCheckout,
    getCheckoutPrices: mockGetCheckoutPrices,
  }),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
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
  mockPricingVariant: {
    current: 'minimal' as
      | 'passes-first'
      | 'minimal'
      | 'unlimited-first'
      | 'semester-first'
      | 'sellers-first'
      | 'mcp-day-first',
  },
}));

vi.mock('../../lib/hooks/usePricingOrderVariant', () => ({
  usePricingOrderVariant: () => mockPricingVariant.current,
}));

beforeEach(() => {
  mockPricingVariant.current = 'minimal';
  mockGetCheckoutPrices.mockResolvedValue(null);
});

type AnalyticsGlobals = {
  hj?: ReturnType<typeof vi.fn>;
  gtag?: ReturnType<typeof vi.fn>;
};

const renderAt = (
  path: string,
  props: Partial<Parameters<typeof PricingPage>[0]> = {}
) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <PricingPage isLoggedIn={false} {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('PricingPage try-free CTA', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it('renders no Convert a deck free link for any visitor', () => {
    renderAt('/pricing', { isLoggedIn: false });
    expect(
      screen.queryByRole('link', { name: 'Convert a deck free' })
    ).not.toBeInTheDocument();
  });
});

describe('PricingPage app answer', () => {
  const APP_ANSWER =
    'Yes. The 2anki app for iPhone, iPad, and Mac is free to download from the App Store, alongside the web app. It converts Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights on the device. The same plans apply: Day Pass, Week Pass, Semester Pass, and Pro are available as in-app purchases.';

  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it.each([
    'sellers-first',
    'mcp-day-first',
    'passes-first',
    'minimal',
    'unlimited-first',
    'semester-first',
  ] as const)('shows the app answer on the %s arm', (arm) => {
    mockPricingVariant.current = arm;
    renderAt('/pricing');
    expect(screen.getByText(APP_ANSWER)).toBeInTheDocument();
  });

  it.each([
    ['a signed-in free visitor', false, { subscriber: false, patreon: false }],
    ['a Pro subscriber', true, { subscriber: true, planSource: 'stripe' }],
    [
      'a pass holder',
      true,
      {
        subscriber: true,
        passKind: '120d',
        passExpiresAt: '2999-01-01T00:00:00.000Z',
      },
    ],
    ['a lifetime holder', true, { patreon: true }],
  ] as const)(
    'shows the app answer to %s',
    (_visitor, unlimited, entitlement) => {
      mockUseCardUsage.mockReturnValue({
        cards_used: 60,
        cards_limit: 100,
        unlimited,
        loading: false,
      });
      renderAt('/pricing', {
        isLoggedIn: true,
        entitlement: entitlement as never,
      });
      expect(screen.getByText(APP_ANSWER)).toBeInTheDocument();
    }
  );

  it('puts the app answer in the FAQ structured data', () => {
    mockPricingVariant.current = 'sellers-first';
    renderAt('/pricing');
    const faqData = Array.from(
      document.querySelectorAll('script[type="application/ld+json"]')
    )
      .map((script) => script.textContent ?? '')
      .find((json) => json.includes('FAQPage'));
    expect(faqData).toContain(APP_ANSWER);
  });
});

describe('PricingPage Pro benefits', () => {
  it('lists parallel conversions as a benefit', () => {
    renderAt('/pricing');
    expect(
      screen.getAllByText('Run multiple conversions at once').length
    ).toBeGreaterThan(0);
  });

  it('marks the Day Pass most popular and the Semester Pass best value', () => {
    renderAt('/pricing');
    expect(
      screen.getByText('Most popular').closest('div')?.textContent
    ).toContain('Day Pass');
    expect(
      screen.getByText('Best value').closest('div')?.textContent
    ).toContain('Semester Pass');
    expect(
      screen.getByRole('button', { name: /^Get Week Pass · / })
    ).toBeInTheDocument();
  });
});

describe('PricingPage layout', () => {
  it('renders the Pro card', () => {
    renderAt('/pricing');
    expect(screen.getAllByText('Pro').length).toBeGreaterThan(0);
  });

  it('does not show the auto-sync upsell context banner', () => {
    renderAt('/pricing?upsell=auto-sync', { isLoggedIn: true });
    expect(
      screen.queryByText(
        'Auto Sync sends any deck straight to your Anki — no downloading, no importing.'
      )
    ).not.toBeInTheDocument();
  });

  it('does not offer Lifetime to new members', () => {
    renderAt('/pricing');
    expect(
      screen.queryByRole('link', { name: 'Request Lifetime' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Lifetime' })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('From $345')).not.toBeInTheDocument();
  });

  it('shows the v2 fallback Pro price in the comparison table', async () => {
    renderAt('/pricing');
    expect(await screen.findByText('$7.99 / mo')).toBeInTheDocument();
  });

  it('shows the fetched v2 Pro price in the comparison table', async () => {
    mockGetCheckoutPrices.mockResolvedValue({
      monthly: { cents: 799 },
      annual: { cents: 6400 },
      legacy: false,
      lockInDeadline: null,
    });
    renderAt('/pricing');
    expect(await screen.findByText('$7.99 / mo')).toBeInTheDocument();
    expect(screen.queryByText('$6 / mo')).not.toBeInTheDocument();
  });

  it('shows the Pay once section label', () => {
    renderAt('/pricing');
    expect(screen.getByText('Pay once, no subscription')).toBeInTheDocument();
  });

  it('shows the subscription section label', () => {
    renderAt('/pricing');
    expect(screen.getByText('Prefer a subscription?')).toBeInTheDocument();
  });

  it('leads with the pay-once passes above the monthly plans', () => {
    renderAt('/pricing');
    const passLabel = screen.getByText('Pay once, no subscription');
    const monthlyLabel = screen.getByText('Prefer a subscription?');
    expect(
      passLabel.compareDocumentPosition(monthlyLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('leads with the monthly plans when the variant is unlimited-first', () => {
    mockPricingVariant.current = 'unlimited-first';
    renderAt('/pricing');
    const monthlyLabel = screen.getByText('Prefer a subscription?');
    const passLabel = screen.getByText('Pay once, no subscription');
    expect(
      monthlyLabel.compareDocumentPosition(passLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText('Most popular')).toBeInTheDocument();
  });

  it('shows no Plans eyebrow above the heading in the full-header variant', () => {
    mockPricingVariant.current = 'unlimited-first';
    renderAt('/pricing');
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/No account needed to start/)).toBeInTheDocument();
    expect(screen.queryByText('Plans')).not.toBeInTheDocument();
  });

  it('makes no unverifiable learner-count claim', () => {
    renderAt('/pricing');
    expect(screen.queryByText(/learners worldwide/i)).not.toBeInTheDocument();
  });

  it('drops the kicker, intro, and social proof in the minimal variant', () => {
    mockPricingVariant.current = 'minimal';
    renderAt('/pricing');
    expect(screen.queryByText('Plans')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Trusted by 19,000+ learners worldwide')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/No account needed to start/)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Get Day Pass · / })
    ).toBeInTheDocument();
  });

  it('leads the pass row with a featured Semester Pass in the semester-first variant', () => {
    mockPricingVariant.current = 'semester-first';
    renderAt('/pricing');
    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings.indexOf('Semester Pass')).toBeLessThan(
      headings.indexOf('Week Pass')
    );
    expect(headings.indexOf('Week Pass')).toBeLessThan(
      headings.indexOf('Day Pass')
    );
    const badges = screen.getAllByText('Most popular');
    expect(badges).toHaveLength(1);
    expect(badges[0].closest('div')?.textContent).toContain('Day Pass');
    expect(
      screen.getByText('Best value').closest('div')?.textContent
    ).toContain('Semester Pass');
    expect(screen.getByTestId('unlimited-card').className).not.toContain(
      'cardPro'
    );
    expect(screen.queryByText('Plans')).not.toBeInTheDocument();
    const passLabel = screen.getByText('Pay once, no subscription');
    const monthlyLabel = screen.getByText('Prefer a subscription?');
    expect(
      passLabel.compareDocumentPosition(monthlyLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('orders the plans Semester Pass, Pro, Day Pass, Week Pass in the sellers-first variant', () => {
    mockPricingVariant.current = 'sellers-first';
    renderAt('/pricing');
    const plans = screen.getByTestId('unlimited-card').parentElement;
    expect(
      Array.from(plans?.children ?? []).map(
        (card) => card.querySelector('h3')?.textContent
      )
    ).toEqual(['Semester Pass', 'Pro', 'Day Pass', 'Week Pass']);
  });

  it('highlights only the Semester Pass in the sellers-first variant', () => {
    mockPricingVariant.current = 'sellers-first';
    renderAt('/pricing');
    const plans = screen.getByTestId('unlimited-card').parentElement;
    expect(
      Array.from(plans?.children ?? []).map((card) =>
        card.className.includes('cardPro')
      )
    ).toEqual([true, false, false, false]);
  });

  it('drops the pay-once and subscription section labels in the sellers-first variant', () => {
    mockPricingVariant.current = 'sellers-first';
    renderAt('/pricing');
    expect(
      screen.queryByText('Pay once, no subscription')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Prefer a subscription?')
    ).not.toBeInTheDocument();
  });

  it('shows the risk-reversal reassurance strip', () => {
    renderAt('/pricing');
    expect(screen.getByText('Cancel anytime in one click')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your decks are yours: native .apkg that works in any Anki client'
      )
    ).toBeInTheDocument();
  });

  it('makes no promise that a subscription can be paused', () => {
    renderAt('/pricing');
    expect(screen.getByTestId('unlimited-card')).not.toHaveTextContent(
      /pause/i
    );
  });

  it('shows Day Pass and Week Pass as full cards with visible buttons', () => {
    renderAt('/pricing');
    expect(
      screen.getByRole('button', { name: /^Get Day Pass · / })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Get Week Pass · / })
    ).toBeInTheDocument();
  });

  it('shows philosophy line', () => {
    renderAt('/pricing');
    expect(
      screen.getByText('Free works forever. Paid plans support 2anki.net.')
    ).toBeInTheDocument();
  });

  it('renders the feature overview grid', () => {
    renderAt('/pricing');
    expect(
      screen.getByRole('heading', { name: 'Everything 2anki does' })
    ).toBeInTheDocument();
  });

  it('renders the plan comparison table', () => {
    renderAt('/pricing');
    expect(
      screen.getByRole('heading', { name: 'Compare every plan' })
    ).toBeInTheDocument();
  });

  it('renders the FAQ section with visible questions', () => {
    renderAt('/pricing');
    expect(
      screen.getByRole('heading', { name: 'Questions & answers' })
    ).toBeInTheDocument();
    expect(screen.getByText('What is the Pro plan?')).toBeInTheDocument();
  });
});

describe('PricingPage paywall telemetry', () => {
  beforeEach(() => {
    (globalThis as AnalyticsGlobals).hj = vi.fn();
    (globalThis as AnalyticsGlobals).gtag = vi.fn();
  });

  afterEach(() => {
    delete (globalThis as AnalyticsGlobals).hj;
    delete (globalThis as AnalyticsGlobals).gtag;
  });

  it.each([
    'limit-wall',
    'downloads-limit',
    'card-limit-partial',
    'truncated-conversion',
    'mindmap-limit',
    'note-type-ai-paywall',
    'chat-paywall',
    'upload-partial',
    'upload-throwaway-hint',
  ])(
    'fires paywall_pricing_viewed with the paywall that sent the visitor (source=%s)',
    (source) => {
      renderAt(`/pricing?source=${source}`);
      expect((globalThis as AnalyticsGlobals).hj).toHaveBeenCalledWith(
        'event',
        'paywall_pricing_viewed'
      );
      expect((globalThis as AnalyticsGlobals).gtag).toHaveBeenCalledWith(
        'event',
        'paywall_pricing_viewed',
        { paywall_source: source }
      );
    }
  );

  it('does not fire paywall_pricing_viewed without a source', () => {
    renderAt('/pricing');
    expect((globalThis as AnalyticsGlobals).hj).not.toHaveBeenCalled();
    expect((globalThis as AnalyticsGlobals).gtag).not.toHaveBeenCalled();
  });

  it.each(['someone%40example.com', 'john-smith', 'paywall-cancel'])(
    'sends paywall_source other, not the value, for a source off the paywall list (source=%s)',
    (source) => {
      renderAt(`/pricing?source=${source}`);
      expect((globalThis as AnalyticsGlobals).gtag).toHaveBeenCalledWith(
        'event',
        'paywall_pricing_viewed',
        { paywall_source: 'other' }
      );
      expect((globalThis as AnalyticsGlobals).gtag).toHaveBeenCalledTimes(1);
    }
  );
});

describe('PricingPage pricing honesty', () => {
  it('does not mention Anki desktop in browser anywhere on the page', () => {
    renderAt('/pricing');
    expect(
      screen.queryByText(/anki desktop in your browser/i)
    ).not.toBeInTheDocument();
  });

  it('shows the accurate Anki → Notion note caps (1,000 free / 10,000 paid)', () => {
    renderAt('/pricing');
    expect(
      screen.getByRole('row', { name: /Anki → Notion notes/ })
    ).toBeInTheDocument();
    expect(screen.getAllByText('1,000').length).toBeGreaterThan(0);
    expect(screen.getAllByText('10,000').length).toBeGreaterThan(0);
  });
});

describe('PricingPage internal event tracking', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it('tracks paywall_shown with surface=pricing_page on mount', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderAt('/pricing');

    expect(trackMock).toHaveBeenCalledWith('paywall_shown', {
      surface: 'pricing_page',
      variant: 'minimal',
    });
  });

  it('tracks paywall_upgrade_clicked with plan=day_pass when Day Pass is clicked', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/day',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(screen.getByRole('button', { name: /^Get Day Pass · / }));

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'pricing_page',
        plan: 'day_pass',
        variant: 'minimal',
      });
    });
  });

  it('tracks paywall_upgrade_clicked with plan=week_pass when Week Pass is clicked', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/week',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(screen.getByRole('button', { name: /^Get Week Pass · / }));

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'pricing_page',
        plan: 'week_pass',
        variant: 'minimal',
      });
    });
  });

  it('tracks paywall_upgrade_clicked with plan=semester_pass and starts checkout', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartPassCheckout.mockClear();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/semester',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(
      screen.getByRole('button', { name: /^Get Semester Pass · / })
    );

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'pricing_page',
        plan: 'semester_pass',
        variant: 'minimal',
      });
    });
    expect(mockStartPassCheckout).toHaveBeenCalledWith(
      '120d',
      'minimal',
      'pricing_page'
    );
  });

  it('tracks paywall_upgrade_clicked with plan=unlimited when Upgrade button is clicked', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartUnlimitedCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/unlimited',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'pricing_page',
        plan: 'unlimited',
        variant: 'minimal',
      });
    });
  });
});

describe('PricingPage duplicate-purchase conflict', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
    mockStartPassCheckout.mockReset();
    mockStartUnlimitedCheckout.mockReset();
  });

  it('shows when an active pass ends when buying another pass', async () => {
    mockStartPassCheckout.mockResolvedValue({
      status: 'conflict',
      code: 'pass_still_active',
      expiresAt: '2026-10-08T12:00:00.000Z',
    });
    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(screen.getByRole('button', { name: /^Get Day Pass · / }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your pass runs until');
    expect(alert.textContent).toContain('2026');
  });

  it('names the active subscription when buying Pro again', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue({
      status: 'conflict',
      code: 'already_subscribed',
      expiresAt: null,
    });
    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'You already have an active subscription'
    );
  });
});

describe('PricingPage with an unpaid earlier plan', () => {
  const lapsedConflict = {
    status: 'conflict',
    code: 'lapsed_subscription',
    expiresAt: null,
    lapsedPlan: {
      amount: 200,
      currency: 'eur',
      interval: 'month',
      payUrl: 'https://invoice.stripe.com/i/test',
    },
  };

  beforeEach(() => {
    mockStartUnlimitedCheckout.mockReset();
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });
  });

  it('asks the person to pay the old plan or end it, and says what each does', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue(lapsedConflict);
    renderAt('/pricing', { isLoggedIn: true });

    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    expect(
      await screen.findByRole('heading', {
        name: "Your current plan's last payment didn't go through",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You're on €2\.00 a month, and its latest payment/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Pay and keep my plan' })
    ).toHaveAttribute('href', 'https://invoice.stripe.com/i/test');
    expect(
      screen.getByText(/You can't go back to €2\.00 a month later/)
    ).toBeInTheDocument();
    expect(mockStartUnlimitedCheckout).toHaveBeenCalledTimes(1);
    expect(mockStartUnlimitedCheckout).toHaveBeenCalledWith(
      'month',
      'minimal',
      'pricing_page',
      false
    );
  });

  it('ends the old plan only after the person picks the switch', async () => {
    mockStartUnlimitedCheckout
      .mockResolvedValueOnce(lapsedConflict)
      .mockResolvedValueOnce({ url: 'https://checkout.stripe.com/switch' });
    renderAt('/pricing', { isLoggedIn: true });

    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'End it and switch to Pro' })
    );

    await waitFor(() => {
      expect(globalThis.location.href).toBe(
        'https://checkout.stripe.com/switch'
      );
    });
    expect(mockStartUnlimitedCheckout).toHaveBeenLastCalledWith(
      'month',
      'minimal',
      'pricing_page',
      true
    );
  });

  it('points to the account page when there is no invoice to pay', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue({
      ...lapsedConflict,
      lapsedPlan: { ...lapsedConflict.lapsedPlan, payUrl: null },
    });
    renderAt('/pricing', { isLoggedIn: true });

    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    expect(
      await screen.findByRole('link', { name: 'Pay and keep my plan' })
    ).toHaveAttribute('href', '/account');
  });

  it('explains a currency clash instead of a generic error', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue({
      status: 'conflict',
      code: 'currency_conflict',
      expiresAt: null,
    });
    renderAt('/pricing', { isLoggedIn: true });

    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Your earlier plan is billed in another currency'
    );
  });
});

describe('PricingPage anonymous upgrade-click tracking', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it('starts an anonymous Day Pass checkout without a login detour', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartPassCheckout.mockClear();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.test/anon-day',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: false });
    fireEvent.click(screen.getByRole('button', { name: /^Get Day Pass · / }));

    expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'pricing_page',
      plan: 'day_pass',
      variant: 'minimal',
    });
    await waitFor(() => {
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '24h',
        'minimal',
        'pricing_page'
      );
      expect(globalThis.location.href).toBe(
        'https://checkout.stripe.test/anon-day'
      );
    });
  });

  it('starts an anonymous Week Pass checkout without a login detour', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartPassCheckout.mockClear();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.test/anon-week',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: false });
    fireEvent.click(screen.getByRole('button', { name: /^Get Week Pass · / }));

    expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'pricing_page',
      plan: 'week_pass',
      variant: 'minimal',
    });
    await waitFor(() => {
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '7d',
        'minimal',
        'pricing_page'
      );
      expect(globalThis.location.href).toBe(
        'https://checkout.stripe.test/anon-week'
      );
    });
  });

  it('tracks paywall_upgrade_clicked then redirects to login for an anonymous Pro click', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    mockStartUnlimitedCheckout.mockClear();
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: false });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    expect(trackMock).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'pricing_page',
      plan: 'unlimited',
      variant: 'minimal',
    });
    expect(globalThis.location.href).toBe(
      `/login?redirect=${encodeURIComponent('/pricing')}`
    );
    expect(mockStartUnlimitedCheckout).not.toHaveBeenCalled();
  });
});

describe('PricingPage landing_page_viewed telemetry', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it('fires landing_page_viewed once on mount tagged with the pricing path', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderAt('/pricing');

    const calls = trackMock.mock.calls.filter(
      ([name]) => name === 'landing_page_viewed'
    );
    expect(calls).toEqual([['landing_page_viewed', { path: '/pricing' }]]);
  });
});

describe('PricingPage pricing_left telemetry', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires pricing_left with seconds_on_page when unmounted', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const { unmount } = renderAt('/pricing');
    vi.advanceTimersByTime(8000);
    act(() => {
      unmount();
    });

    expect(trackMock).toHaveBeenCalledWith('pricing_left', {
      seconds_on_page: 8,
    });
  });

  it('fires pricing_left with 0 seconds when unmounted immediately', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    const { unmount } = renderAt('/pricing');
    act(() => {
      unmount();
    });

    expect(trackMock).toHaveBeenCalledWith('pricing_left', {
      seconds_on_page: 0,
    });
  });
});

describe('PricingPage quota_remaining in paywall_shown', () => {
  it('includes quota_remaining when card usage is available', async () => {
    mockUseCardUsage.mockReturnValue({
      cards_used: 60,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderAt('/pricing');

    expect(trackMock).toHaveBeenCalledWith('paywall_shown', {
      surface: 'pricing_page',
      quota_remaining: 40,
      variant: 'minimal',
    });
  });

  it('includes quota_remaining on the sellers-first order for a free visitor at the limit', async () => {
    mockPricingVariant.current = 'sellers-first';
    mockUseCardUsage.mockReturnValue({
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
      loading: false,
    });
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderAt('/pricing', { isLoggedIn: true });

    expect(trackMock).toHaveBeenCalledWith('paywall_shown', {
      surface: 'pricing_page',
      quota_remaining: 0,
      variant: 'sellers-first',
    });
    expect(
      screen.getByRole('button', { name: /^Get Semester Pass · / })
    ).toBeInTheDocument();
  });

  it('omits quota_remaining when card usage is not loaded', async () => {
    mockUseCardUsage.mockReturnValue(null);
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();

    renderAt('/pricing');

    expect(trackMock).toHaveBeenCalledWith('paywall_shown', {
      surface: 'pricing_page',
      variant: 'minimal',
    });
  });
});

describe('PricingPage Pro billing toggle', () => {
  it('renders the billing toggle with both options by default', () => {
    renderAt('/pricing');
    const group = screen.getByRole('radiogroup', { name: 'Billing cycle' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Monthly' })).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: 'Yearly · save 33%' })
    ).toBeInTheDocument();
  });

  it('selects Monthly by default with the monthly hero price', () => {
    renderAt('/pricing');
    expect(screen.getByRole('radio', { name: 'Monthly' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByText('$7.99')).toBeInTheDocument();
    expect(
      screen.getByText('$7.99 billed today, then monthly')
    ).toBeInTheDocument();
  });

  it('switches the hero to the annual price and terms after selecting Yearly', () => {
    renderAt('/pricing');
    fireEvent.click(screen.getByRole('radio', { name: 'Yearly · save 33%' }));
    expect(screen.getByText('$5.33')).toBeInTheDocument();
    expect(
      screen.getByText('$64 billed today, then yearly · save 33%')
    ).toBeInTheDocument();
  });

  it('calls startUnlimitedCheckout with month by default', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/month',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );

    await waitFor(() => {
      expect(mockStartUnlimitedCheckout).toHaveBeenCalledWith(
        'month',
        'minimal',
        'pricing_page',
        false
      );
    });
  });

  it('calls startUnlimitedCheckout with year when Yearly is selected', async () => {
    mockStartUnlimitedCheckout.mockResolvedValue({
      url: 'https://checkout.stripe.com/year',
    });
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });

    renderAt('/pricing', { isLoggedIn: true });
    fireEvent.click(screen.getByRole('radio', { name: 'Yearly · save 33%' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed yearly' })
    );

    await waitFor(() => {
      expect(mockStartUnlimitedCheckout).toHaveBeenCalledWith(
        'year',
        'minimal',
        'pricing_page',
        false
      );
    });
  });

  it('redirects to login when logged-out user clicks Upgrade', () => {
    Object.defineProperty(globalThis, 'location', {
      writable: true,
      value: { href: '' },
    });
    renderAt('/pricing', { isLoggedIn: false });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Pro, billed monthly' })
    );
    expect(globalThis.location.href).toBe(
      `/login?redirect=${encodeURIComponent('/pricing')}`
    );
  });

  it('fires producer_entry_viewed once when the educators section is seen', async () => {
    const { track } = await import('../../lib/analytics/track');
    const trackMock = vi.mocked(track);
    trackMock.mockClear();
    renderAt('/pricing');
    await waitFor(() =>
      expect(
        trackMock.mock.calls.filter(
          ([name]) => name === 'producer_entry_viewed'
        )
      ).toEqual([['producer_entry_viewed', { source: 'pricing_page' }]])
    );
  });
});

const renderPricing = (entitlement: unknown) =>
  renderAt('/pricing', {
    isLoggedIn: true,
    entitlement: entitlement as never,
  });

describe('PricingPage entitlement awareness', () => {
  const buyButtons = () =>
    screen
      .queryAllByRole('button')
      .filter((b) => /get |upgrade/i.test(b.textContent ?? ''));

  it('does not offer a lifetime holder anything to buy', () => {
    renderPricing({ patreon: true });

    expect(buyButtons()).toHaveLength(0);
  });

  it('does not offer an active subscriber a second subscription', () => {
    renderPricing({ subscriber: true, planSource: 'stripe' });

    expect(buyButtons()).toHaveLength(0);
  });

  it('keeps the purchase options for a pass holder, who may still upgrade', () => {
    renderPricing({
      subscriber: true,
      passKind: '120d',
      passExpiresAt: new Date(Date.now() + 8.64e7).toISOString(),
    });

    expect(screen.getAllByText(/Semester Pass/).length).toBeGreaterThan(0);
    expect(buyButtons().length).toBeGreaterThan(0);
  });

  it('shows a pass holder all four plans on the sellers-first order', () => {
    mockPricingVariant.current = 'sellers-first';
    renderPricing({
      subscriber: true,
      passKind: '24h',
      passExpiresAt: new Date(Date.now() + 8.64e7).toISOString(),
    });

    const plans = screen.getByTestId('unlimited-card').parentElement;
    expect(
      Array.from(plans?.children ?? []).map(
        (card) => card.querySelector('h3')?.textContent
      )
    ).toEqual(['Semester Pass', 'Pro', 'Day Pass', 'Week Pass']);
  });

  it('shows the full menu to someone with no entitlement', () => {
    renderPricing(undefined);

    expect(buyButtons().length).toBeGreaterThan(0);
  });
});

describe('PricingPage billing interval survives the trip through sign-in', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens on yearly when the URL already names it', () => {
    renderAt('/pricing?interval=year');

    expect(
      screen.getByRole('button', { name: /billed yearly/i })
    ).toBeInTheDocument();
  });

  it('opens on monthly when the URL names nothing', () => {
    renderAt('/pricing');

    expect(
      screen.getByRole('button', { name: /billed monthly/i })
    ).toBeInTheDocument();
  });

  it('sends a signed-out yearly choice to sign-in with the interval attached', () => {
    const locationStub = { href: '' };
    vi.stubGlobal('location', locationStub);

    renderAt('/pricing?interval=year', { isLoggedIn: false });
    fireEvent.click(screen.getByRole('button', { name: /billed yearly/i }));

    expect(locationStub.href).toBe(
      `/login?redirect=${encodeURIComponent('/pricing?interval=year')}`
    );
  });

  it('sends a signed-out monthly choice to sign-in without an interval', () => {
    const locationStub = { href: '' };
    vi.stubGlobal('location', locationStub);

    renderAt('/pricing', { isLoggedIn: false });
    fireEvent.click(screen.getByRole('button', { name: /billed monthly/i }));

    expect(locationStub.href).toBe(
      `/login?redirect=${encodeURIComponent('/pricing')}`
    );
  });

  it('records the yearly choice in the URL so a remount cannot reset it', () => {
    renderAt('/pricing');

    fireEvent.click(screen.getByRole('radio', { name: /yearly/i }));

    expect(
      screen.getByRole('button', { name: /billed yearly/i })
    ).toBeInTheDocument();
  });
});

describe('PricingPage without Auto Sync for sale', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it.each([
    ['a signed-out visitor', false, undefined],
    ['a signed-in free user', true, { subscriber: false, patreon: false }],
    [
      'a Pro subscriber',
      true,
      { subscriber: true, planSource: 'stripe' as const, passKind: null },
    ],
    [
      'a pass holder',
      true,
      {
        subscriber: true,
        planSource: 'stripe' as const,
        passKind: '7d' as const,
      },
    ],
    [
      'an Auto Sync subscriber',
      true,
      { subscriber: true, planSource: 'stripe' as const, passKind: null },
    ],
    ['a comp Auto Sync holder', true, { subscriber: false, patreon: false }],
    ['a lifetime holder', true, { patreon: true }],
    [
      'an Apple subscriber',
      true,
      { subscriber: true, planSource: 'apple' as const },
    ],
  ])('offers %s no Auto Sync plan', async (_who, isLoggedIn, entitlement) => {
    renderAt('/pricing', { isLoggedIn, entitlement });

    await screen.findByText(
      'Prices in USD. Your card is charged in your local currency at checkout.'
    );
    expect(screen.queryByTestId('auto-sync-card')).not.toBeInTheDocument();
    expect(screen.queryByText('Sync from Notion')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Auto Sync/ })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Auto Sync/ })
    ).not.toBeInTheDocument();
  });

  it.each([
    'minimal',
    'unlimited-first',
    'semester-first',
    'sellers-first',
    'mcp-day-first',
  ] as const)('offers no Auto Sync plan on the %s arm', async (arm) => {
    mockPricingVariant.current = arm;

    renderAt('/pricing', {
      isLoggedIn: true,
      entitlement: { subscriber: false, patreon: false },
    });

    await screen.findByText(
      'Prices in USD. Your card is charged in your local currency at checkout.'
    );
    expect(screen.queryByTestId('auto-sync-card')).not.toBeInTheDocument();
    expect(screen.queryByText('Sync from Notion')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Auto Sync/ })
    ).not.toBeInTheDocument();
  });
});

describe('PricingPage after a failed renewal', () => {
  const lapsedEntitlement = {
    subscriber: false,
    patreon: false,
    subscriptionInfo: { email: 'payer@example.com' },
  };

  beforeEach(() => {
    vi.mocked(getSubscriptionStatus).mockReset();
    vi.mocked(getSubscriptionStatus).mockResolvedValue({ subscriptions: [] });
  });

  const subscription = (status: string) => ({
    id: 'sub_test',
    status,
    created: null,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    current_period_end: null,
    paused_until: null,
    cancellation_reason: null,
    plan: null,
  });

  it.each(['semester-first', 'sellers-first', 'mcp-day-first'] as const)(
    'sends the person to fix the payment above the plans on the %s arm',
    async (arm) => {
      mockPricingVariant.current = arm;
      vi.mocked(getSubscriptionStatus).mockResolvedValue({
        subscriptions: [subscription('past_due')],
      });

      renderAt('/pricing', {
        isLoggedIn: true,
        entitlement: lapsedEntitlement,
      });

      const fix = await screen.findByRole('link', {
        name: 'Update payment details',
      });
      const [firstPlan] = screen.getAllByRole('button', {
        name: /^Get (Day|Week|Semester) Pass · /,
      });
      expect(
        fix.compareDocumentPosition(firstPlan) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  );

  it.each([
    [
      'a paused subscription',
      [{ ...subscription('active'), paused_until: 1893456000 }],
    ],
    ['an incomplete first charge', [subscription('incomplete')]],
    [
      'an active plan beside a lapsed one',
      [subscription('active'), subscription('past_due')],
    ],
  ])('shows no notice for %s', async (_who, subscriptions) => {
    vi.mocked(getSubscriptionStatus).mockResolvedValue({ subscriptions });

    renderAt('/pricing', { isLoggedIn: true, entitlement: lapsedEntitlement });

    await waitFor(() => expect(getSubscriptionStatus).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      screen.queryByRole('link', { name: 'Update payment details' })
    ).not.toBeInTheDocument();
  });

  it('shows a former subscriber who cancelled no notice', async () => {
    vi.mocked(getSubscriptionStatus).mockResolvedValue({
      subscriptions: [subscription('canceled')],
    });

    renderAt('/pricing', { isLoggedIn: true, entitlement: lapsedEntitlement });

    await waitFor(() => expect(getSubscriptionStatus).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      screen.queryByRole('link', { name: 'Update payment details' })
    ).not.toBeInTheDocument();
  });

  it('keeps the plans and shows no notice when the read fails', async () => {
    vi.mocked(getSubscriptionStatus).mockRejectedValue(
      new Error('stripe down')
    );

    renderAt('/pricing', { isLoggedIn: true, entitlement: lapsedEntitlement });

    await waitFor(() => expect(getSubscriptionStatus).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      screen.queryByRole('link', { name: 'Update payment details' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Get Week Pass · / })
    ).toBeInTheDocument();
  });

  it.each([
    ['a signed-out visitor', undefined],
    ['someone who has never paid', { subscriber: false, patreon: false }],
    ['a subscriber', { ...lapsedEntitlement, subscriber: true }],
    [
      'a pass holder with a lapsed plan',
      { ...lapsedEntitlement, subscriber: true, passKind: '7d' as const },
    ],
    [
      'an Apple subscriber with a lapsed plan',
      { ...lapsedEntitlement, subscriber: true, planSource: 'apple' as const },
    ],
  ])('does not read Stripe for %s', (_who, entitlement) => {
    renderAt('/pricing', { isLoggedIn: entitlement != null, entitlement });

    expect(getSubscriptionStatus).not.toHaveBeenCalled();
  });
});

describe('PricingPage seller disclosure link', () => {
  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it.each([
    ['a signed-out visitor', false, undefined],
    ['a signed-in free user', true, { subscriber: false, patreon: false }],
    ['a subscriber', true, { subscriber: true, planSource: 'stripe' }],
  ])(
    'links the Japanese seller disclosure for %s',
    (_who, isLoggedIn, entitlement) => {
      renderAt('/pricing', { isLoggedIn, entitlement: entitlement as never });
      expect(
        screen.getByRole('link', { name: '特定商取引法に基づく表記' })
      ).toHaveAttribute('href', '/tokushoho/');
    }
  );
});

describe('PricingPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  beforeEach(() => {
    mockUseCardUsage.mockReturnValue(null);
  });

  it('owns one canonical, the pricing URL, over a stale prerendered one', () => {
    renderAt('/pricing');
    expect(canonicalHrefs()).toEqual(['https://2anki.net/pricing/']);
  });
});
