import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { FavoritesPage } from './FavoritesPage';
import NotionObject from '../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
const mockGetFavorites = vi.fn();
vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    convert: mockConvert,
    getJobs: mockGetJobs,
    getFavorites: mockGetFavorites,
  }),
}));

const mockUseUserLocals = vi.fn(() => ({ data: undefined }) as unknown);
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

const CUE =
  'Free plan: 1 conversion at a time. Convert this page once your current deck is ready.';
const POLL_MS = 5000;

const favorites: NotionObject[] = [
  {
    object: 'page',
    id: 'page-first',
    title: 'Cell Biology',
    url: 'https://notion.so/page-first',
    isFavorite: true,
  },
  {
    object: 'page',
    id: 'page-second',
    title: 'Organic Chemistry',
    url: 'https://notion.so/page-second',
    isFavorite: true,
  },
];

const AUTO_SYNC = {
  user: { id: 1 },
  locals: { patreon: false, subscriber: false },
  autoSyncActive: true,
};

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

describe('FavoritesPage for an Auto Sync user', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockGetFavorites.mockReset();
    mockGetFavorites.mockResolvedValue(favorites);
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'started' },
    ]);
    mockUseUserLocals.mockReturnValue({ data: AUTO_SYNC });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows no free plan cue and still shows the deck as done', async () => {
    render(
      <MemoryRouter>
        <FavoritesPage setError={vi.fn()} />
      </MemoryRouter>
    );
    await advance(0);
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[0]
    );
    await advance(0);
    expect(screen.queryByText(CUE)).not.toBeInTheDocument();

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
    await advance(POLL_MS);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
    expect(screen.getByText(/Done/)).toBeInTheDocument();
  });
});
