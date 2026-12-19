import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import StudyStatsSection from './StudyStatsSection';
import { Backend } from '../../../lib/backend/Backend';
import { AnkifyStats } from './types';

const chartModule = vi.hoisted(() => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { loads: 0, gate, release: () => release() };
});

vi.mock('./DeckBreakdownChart', async () => {
  chartModule.loads += 1;
  await chartModule.gate;
  return { default: () => <p>deck chart</p> };
});

const renderSection = (resolver: () => Promise<AnkifyStats>) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const backend = { getAnkifyStats: vi.fn(resolver) } as unknown as Backend;
  return render(
    <QueryClientProvider client={queryClient}>
      <StudyStatsSection backend={backend} />
    </QueryClientProvider>
  );
};

const connected: AnkifyStats = {
  connected: true,
  reviewedToday: 1,
  reviewedThisYear: 9,
  currentStreak: 3,
  longestStreak: 3,
  reviewsByDay: [{ date: '2026-06-10', count: 9 }],
  decks: [],
};

describe('StudyStatsSection deck chart loading', () => {
  it('does not load the chart code when Anki is not connected', async () => {
    renderSection(async () => ({ connected: false }));

    await screen.findByText(/Anki isn't connected right now/);
    expect(chartModule.loads).toBe(0);
  });

  it('shows the reading line in the chart slot until the chart code arrives', async () => {
    renderSection(async () => connected);

    await screen.findByText('day streak');
    expect(
      screen.getByText('Reading your reviews from Anki')
    ).toBeInTheDocument();
    expect(screen.queryByText('deck chart')).not.toBeInTheDocument();

    chartModule.release();

    expect(await screen.findByText('deck chart')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByText('Reading your reviews from Anki')
      ).not.toBeInTheDocument()
    );
    expect(chartModule.loads).toBe(1);
  });
});
