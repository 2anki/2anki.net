import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { CARD_USAGE_QUERY_KEY } from '../../lib/hooks/useCardUsage';
import { CardMonthProvider } from '../../lib/limits/CardMonth';
import { SearchPage } from './SearchPage';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    getNotionConnectionInfo: async () => ({
      isConnected: false,
      link: '/api/notion/connect/init',
      workspace: null,
    }),
  }),
}));
vi.mock('../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));
vi.mock('../../lib/backend/getCardUsage', () => ({
  getCardUsage: async () => ({
    cards_used: 0,
    cards_limit: 100,
    unlimited: false,
  }),
}));

it('shows the UTC reset and restores Connect to Notion after rollover for a disconnected free account', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  try {
    vi.setSystemTime(new Date('2027-01-31T23:59:59Z'));
    client.setQueryData(['userLocals'], {
      user: { id: 1 },
      locals: { subscriber: false, patreon: false },
    });
    client.setQueryData([...CARD_USAGE_QUERY_KEY, 1], {
      cards_used: 100,
      cards_limit: 100,
      unlimited: false,
    });
    const view = render(
      <MemoryRouter initialEntries={['/notion']}>
        <QueryClientProvider client={client}>
          <CardMonthProvider>
            <SearchPage setError={vi.fn()} />
          </CardMonthProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const instant = new Date('2027-02-01T00:00:00Z').toLocaleString('en', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(screen.getByText(/100 \/ 100 cards/).textContent).toContain(instant);
    expect(
      screen.queryByRole('link', { name: 'Connect to Notion' })
    ).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.queryByText(/100 \/ 100 cards/)).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Connect to Notion' })
    ).toHaveAttribute('href', '/api/notion/connect/init');
    view.unmount();
  } finally {
    client.clear();
    vi.useRealTimers();
  }
});
