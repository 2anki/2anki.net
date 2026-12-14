import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import PricingPage from './PricingPage';

const mockStartPassCheckout = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    startPassCheckout: mockStartPassCheckout,
    getCheckoutPrices: () => Promise.resolve(null),
  }),
}));

vi.mock('../../components/TopMessage/TopMessage', () => ({
  default: () => null,
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/hooks/useCardUsage', () => ({ useCardUsage: () => null }));

const claim = '42.9999999999.abcDEF_-abcDEF_-abcDEF';

const renderAt = (path: string, hash: string) => {
  Object.defineProperty(globalThis, 'location', {
    writable: true,
    value: { href: '', hash, pathname: '/pricing', search: '' },
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <PricingPage isLoggedIn={false} />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('PricingPage with a connector claim', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockStartPassCheckout.mockReset();
    mockStartPassCheckout.mockResolvedValue({
      url: 'https://stripe.test/pass',
    });
  });

  it('buys a pass for the connected account without asking to sign in', async () => {
    renderAt('/pricing/?ref=mcp&held_until=2099-01-01', `#claim_uid=${claim}`);

    expect(
      screen.getByText(/A pass bought here goes to that account/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /day pass/i })[0]);

    await waitFor(() =>
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '24h',
        'mcp-day-first',
        'pricing_page',
        { held_until: '2099-01-01' },
        claim
      )
    );
  });

  it('buys without the email step when nothing was saved', async () => {
    renderAt('/pricing/?ref=mcp', `#claim_uid=${claim}`);

    expect(
      screen.getByText(/Buy a pass, then ask for the deck again/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /day pass/i })[0]);

    await waitFor(() =>
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '24h',
        'mcp-day-first',
        'pricing_page',
        {},
        claim
      )
    );
  });

  it('confirms the payment on return and offers sign-in instead of plans', () => {
    renderAt('/pricing?ref=mcp&r=1&paid=1', '');

    expect(screen.getByRole('status')).toHaveTextContent('Payment received.');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/upload'
    );
    expect(
      screen.queryByRole('button', { name: /day pass/i })
    ).not.toBeInTheDocument();
  });
});
