import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AccountPage from './AccountPage';

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('./hooks', () => ({
  useSubscriptionStatus: vi.fn(),
}));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/backend/getPassPricing', () => ({
  getPassPricing: vi.fn().mockResolvedValue({
    passes: { '120d': { display: '$29' } },
  }),
}));

vi.mock('./components', () => ({
  UserProfile: () => null,
  PlanDetails: ({ plan }: { plan: string }) => (
    <div data-testid="plan-details">{plan}</div>
  ),
  ClaimSubscription: () => <div>Paid with a different email?</div>,
  SubscriptionManagement: () => null,
  AccountDeletion: () => null,
  LogOutEverywhere: () => null,
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { getSubscriptionStatus } from '../../lib/backend/getSubscriptionStatus';
import { useSubscriptionStatus } from './hooks';

const mockGetSubscriptionStatus = vi.mocked(getSubscriptionStatus);
const mockUseUserLocals = useUserLocals as ReturnType<typeof vi.fn>;
const mockUseSubscriptionStatus = useSubscriptionStatus as ReturnType<
  typeof vi.fn
>;

function renderAccountPage(initialEntry = '/account') {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AccountPage ClaimSubscription gate', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReset();
    mockUseSubscriptionStatus.mockReset();
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: {},
      },
      refetch: vi.fn(),
    });
  });

  it('renders the claim form when the user has no active plan', () => {
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'free',
      hasActivePlan: false,
    });

    renderAccountPage();

    expect(screen.queryByText('Paid with a different email?')).toBeTruthy();
  });

  it('hides the claim form for an active subscriber', () => {
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'subscriber',
      hasActivePlan: true,
    });

    renderAccountPage();

    expect(screen.queryByText('Paid with a different email?')).toBeNull();
  });

  it('hides the claim form for a lifetime user', () => {
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'lifetime',
      hasActivePlan: true,
    });

    renderAccountPage();

    expect(screen.queryByText('Paid with a different email?')).toBeNull();
  });

  it('confirms the purchase when returning with ?credits=added', () => {
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'subscriber',
      hasActivePlan: true,
    });

    renderAccountPage('/account?credits=added');

    expect(screen.getByText(/250 credits added\./)).toBeInTheDocument();
  });

  it('shows no purchase confirmation on a plain account visit', () => {
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'subscriber',
      hasActivePlan: true,
    });

    renderAccountPage();

    expect(screen.queryByText(/250 credits added\./)).toBeNull();
  });
});

describe('AccountPage plan card after a failed renewal', () => {
  const lapsedSubscription = {
    id: 'sub_test',
    status: 'past_due',
    created: null,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    current_period_end: null,
    paused_until: null,
    cancellation_reason: null,
    plan: null,
  };

  const renderWithLocals = (locals: Record<string, unknown>) => {
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: { user: { email: 'learner@example.com' }, locals },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: 'free',
      hasActivePlan: false,
    });
    renderAccountPage();
  };

  beforeEach(() => {
    mockGetSubscriptionStatus.mockReset();
  });

  it('passes the failed payment to the plan card', async () => {
    mockGetSubscriptionStatus.mockResolvedValue({
      subscriptions: [lapsedSubscription],
    });

    renderWithLocals({ subscriptionInfo: { email: 'payer@example.com' } });

    await waitFor(() =>
      expect(screen.getByTestId('plan-details').textContent).toBe('pastDue')
    );
  });

  it('holds the plan card back while the subscription is being read', async () => {
    mockGetSubscriptionStatus.mockReturnValue(new Promise(() => {}));

    renderWithLocals({ subscriptionInfo: { email: 'payer@example.com' } });

    await waitFor(() => expect(mockGetSubscriptionStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('plan-details')).toBeNull();
  });

  it('shows Free once the read finds a cancelled subscription', async () => {
    mockGetSubscriptionStatus.mockResolvedValue({
      subscriptions: [{ ...lapsedSubscription, status: 'canceled' }],
    });

    renderWithLocals({ subscriptionInfo: { email: 'payer@example.com' } });

    await waitFor(() =>
      expect(screen.getByTestId('plan-details').textContent).toBe('free')
    );
  });

  it.each([
    [
      'a paused subscription',
      [{ ...lapsedSubscription, status: 'active', paused_until: 1893456000 }],
    ],
    [
      'an incomplete first charge',
      [{ ...lapsedSubscription, status: 'incomplete' }],
    ],
    [
      'an active plan beside a lapsed one',
      [{ ...lapsedSubscription, status: 'active' }, lapsedSubscription],
    ],
  ])('shows Free for %s', async (_who, subscriptions) => {
    mockGetSubscriptionStatus.mockResolvedValue({ subscriptions });

    renderWithLocals({ subscriptionInfo: { email: 'payer@example.com' } });

    await waitFor(() =>
      expect(screen.getByTestId('plan-details').textContent).toBe('free')
    );
  });

  it('shows Free when the read fails', async () => {
    mockGetSubscriptionStatus.mockRejectedValue(new Error('stripe down'));

    renderWithLocals({ subscriptionInfo: { email: 'payer@example.com' } });

    await waitFor(() =>
      expect(screen.getByTestId('plan-details').textContent).toBe('free')
    );
  });

  it('keeps the pass on the plan card with no lapsed-payment read', () => {
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: {
          subscriber: true,
          passKind: '7d',
          subscriptionInfo: { email: 'payer@example.com' },
        },
      },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: 'weekPass',
      hasActivePlan: true,
    });

    renderAccountPage();

    expect(mockGetSubscriptionStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId('plan-details').textContent).toBe('weekPass');
  });

  it('keeps an Apple plan on the plan card with no lapsed-payment read', () => {
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: {
          subscriber: true,
          planSource: 'apple',
          subscriptionInfo: { email: 'payer@example.com' },
        },
      },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: 'pro',
      hasActivePlan: true,
    });

    renderAccountPage();

    expect(mockGetSubscriptionStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId('plan-details').textContent).toBe('pro');
  });

  it('shows Free with no Stripe read for someone who has never paid', () => {
    renderWithLocals({ subscriptionInfo: {} });

    expect(mockGetSubscriptionStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId('plan-details').textContent).toBe('free');
  });
});

describe('AccountPage Semester Pass renewal banner', () => {
  const NOW = new Date('2027-01-10T12:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;

  const renderPassHolder = (
    passKind: '7d' | '120d',
    daysLeft: number,
    semesterRenewalOpen = passKind === '120d' && daysLeft <= 7
  ) => {
    const passExpiresAt = new Date(
      NOW.getTime() + daysLeft * DAY_MS
    ).toISOString();
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: {
          passKind,
          passExpiresAt,
          subscriber: true,
          semesterRenewalOpen,
        },
      },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: passKind === '120d' ? 'semesterPass' : 'weekPass',
      hasActivePlan: true,
      passExpiresAt,
    });
    renderAccountPage();
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('offers the renewal to a Semester Pass holder in the final week', () => {
    renderPassHolder('120d', 4);

    expect(
      screen.getByRole('region', { name: 'Semester Pass renewal' })
    ).toBeInTheDocument();
  });

  it('shows no renewal to a Semester Pass holder with more than a week left', () => {
    renderPassHolder('120d', 30);

    expect(
      screen.queryByRole('region', { name: 'Semester Pass renewal' })
    ).toBeNull();
  });

  it('shows no renewal to a Week Pass holder in the final days', () => {
    renderPassHolder('7d', 2);

    expect(
      screen.queryByRole('region', { name: 'Semester Pass renewal' })
    ).toBeNull();
  });

  it('shows no renewal in the final week when the server keeps it closed', () => {
    renderPassHolder('120d', 4, false);

    expect(
      screen.queryByRole('region', { name: 'Semester Pass renewal' })
    ).toBeNull();
  });

  it('shows no renewal to a subscriber, whose locals carry no pass', () => {
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: { passKind: null, passExpiresAt: null, subscriber: true },
      },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: 'pro',
      hasActivePlan: true,
      passExpiresAt: null,
    });
    renderAccountPage();

    expect(
      screen.queryByRole('region', { name: 'Semester Pass renewal' })
    ).toBeNull();
  });
});

describe('AccountPage after the Day Pass credit offer was retired', () => {
  const originalFetch = globalThis.fetch;
  let creditRequests = 0;

  beforeEach(() => {
    creditRequests = 0;
    globalThis.fetch = vi.fn(async (url: string) => {
      if (String(url).includes('day-pass-credit')) {
        creditRequests += 1;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          eligible: true,
          display: '$23',
          semesterDisplay: '$29',
          dayPassDisplay: '$6',
          endsAt: '2026-11-14T10:00:00.000Z',
          semesterStartsAt: null,
        }),
      };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    ['a Day Pass holder', 'dayPass', true, { passKind: '24h' }],
    ['a free account whose Day Pass already ended', 'free', false, {}],
    [
      'a past-due subscriber who still holds a running Day Pass',
      'dayPass',
      true,
      {
        subscriber: true,
        passKind: '24h',
        subscriptionInfo: { email: 'payer@example.com' },
      },
    ],
  ])(
    'never asks for the offer for %s',
    async (_who, plan, hasActivePlan, locals) => {
      mockUseUserLocals.mockReturnValue({
        isLoading: false,
        data: { user: { email: 'learner@example.com' }, locals },
        refetch: vi.fn(),
      });
      mockUseSubscriptionStatus.mockReturnValue({ plan, hasActivePlan });

      renderAccountPage();
      await waitFor(() =>
        expect(screen.getByTestId('plan-details').textContent).toBe(plan)
      );
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(creditRequests).toBe(0);
      expect(screen.queryByText(/Move up to the Semester Pass/)).toBeNull();
    }
  );
});

describe('AccountPage after an email confirmation link that did not work', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: { user: { email: 'learner@example.com' }, locals: {} },
      refetch: vi.fn(),
    });
    mockUseSubscriptionStatus.mockReturnValue({
      plan: 'free',
      hasActivePlan: false,
    });
  });

  it('tells a signed-in user the link expired or was already used', () => {
    renderAccountPage('/account?verify_error=expired');
    expect(
      screen.getByText('This link has expired or was already used.')
    ).toBeInTheDocument();
  });

  it.each(['<script>alert(1)</script>', 'toString', ''])(
    'shows the general message for the unknown value %j without echoing it',
    (verifyError) => {
      renderAccountPage(
        `/account?verify_error=${encodeURIComponent(verifyError)}`
      );
      expect(screen.getByText("This link didn't work.")).toBeInTheDocument();
      expect(
        screen.queryByText('<script>alert(1)</script>')
      ).not.toBeInTheDocument();
    }
  );

  it('shows no link message without the parameter', () => {
    renderAccountPage('/account');
    expect(screen.queryByText(/This link/)).toBeNull();
  });
});

describe('AccountPage AI provider picker', () => {
  function renderWithProviders(aiProviders: unknown) {
    mockUseUserLocals.mockReset();
    mockUseSubscriptionStatus.mockReset();
    mockUseSubscriptionStatus.mockReturnValue({
      subscriptionType: 'free',
      hasActivePlan: false,
      isLoading: false,
    });
    mockUseUserLocals.mockReturnValue({
      isLoading: false,
      data: {
        user: { email: 'learner@example.com' },
        locals: {},
        aiProviders,
      },
      refetch: vi.fn(),
    });
    renderAccountPage();
  }

  it.each([
    ['the session has no AI providers', null],
    ['only Anthropic is offered', { offered: ['anthropic'], chosen: null }],
  ])('is hidden when %s', (_label, aiProviders) => {
    renderWithProviders(aiProviders);

    expect(screen.queryByText('AI provider')).toBeNull();
    expect(screen.queryByRole('button', { name: /Anthropic/ })).toBeNull();
  });

  it('shows the offered providers once a second one is offered', () => {
    renderWithProviders({ offered: ['anthropic', 'openai'], chosen: null });

    expect(screen.getByText('AI provider')).toBeInTheDocument();
    expect(
      screen.getByRole('radio', { name: /Claude \(Anthropic\)/ })
    ).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /OpenAI/ })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });
});
