import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
  PlanDetails: () => null,
  ClaimSubscription: () => null,
  SubscriptionManagement: () => null,
  AccountDeletion: () => null,
  LogOutEverywhere: () => null,
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { useSubscriptionStatus } from './hooks';

const mockUseUserLocals = useUserLocals as ReturnType<typeof vi.fn>;
const mockUseSubscriptionStatus = useSubscriptionStatus as ReturnType<
  typeof vi.fn
>;

describe('AccountPage verify_error notice', () => {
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

  it('goes away when the user dismisses it', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/account?verify_error=expired']}>
          <AccountPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(
      screen.getByText('This link has expired or was already used.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(
      screen.queryByText('This link has expired or was already used.')
    ).toBeNull();
  });
});
