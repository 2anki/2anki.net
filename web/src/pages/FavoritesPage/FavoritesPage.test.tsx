import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import { FavoritesPage } from './FavoritesPage';
import NotionObject from '../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
const mockGetFavorites = vi.fn();
const mockDeleteFavorite = vi.fn();
vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    convert: mockConvert,
    getJobs: mockGetJobs,
    getFavorites: mockGetFavorites,
    deleteFavorite: mockDeleteFavorite,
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

const FREE = {
  user: { id: 1 },
  locals: { patreon: false, subscriber: false },
};
const PAYING = {
  user: { id: 1 },
  locals: { patreon: false, subscriber: true },
};

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

async function renderFavorites(data: unknown) {
  mockUseUserLocals.mockReturnValue({ data });
  render(
    <MemoryRouter>
      <FavoritesPage setError={vi.fn()} />
    </MemoryRouter>
  );
  await advance(0);
}

async function convert(index: number) {
  fireEvent.click(
    screen.getAllByRole('button', { name: 'Convert to Anki' })[index]
  );
  await advance(0);
}

describe('FavoritesPage one conversion at a time on the free plan', () => {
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
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns to the Notion search link after removing the last favorite', async () => {
    mockGetFavorites.mockResolvedValueOnce([favorites[0]]);
    mockDeleteFavorite.mockResolvedValueOnce(true);
    await renderFavorites(FREE);

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove from favorites' })
    );
    await advance(0);

    expect(mockDeleteFavorite).toHaveBeenCalledWith('page-first');
    expect(screen.queryByText('Cell Biology')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Search Notion' })).toHaveAttribute(
      'href',
      '/notion'
    );
  });

  it('clears the cue after a one-at-a-time refusal once the running deck is done', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      }),
    });
    await renderFavorites(FREE);
    await convert(1);
    expect(screen.getAllByText(CUE)).toHaveLength(favorites.length);

    await advance(POLL_MS);
    expect(screen.getAllByText(CUE)).toHaveLength(favorites.length);

    mockGetJobs.mockResolvedValue([
      { id: 7, object_id: 'page-elsewhere', status: 'done' },
    ]);
    await advance(POLL_MS);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Convert to Anki' })
    ).toHaveLength(favorites.length);
  });

  it('shows the cue on the other favorites while one converts, then clears it', async () => {
    await renderFavorites(FREE);
    await convert(0);
    expect(screen.getByText(CUE)).toBeInTheDocument();

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
    await advance(POLL_MS);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
    expect(screen.getByText(/Done/)).toBeInTheDocument();
  });

  it.each([
    ['a paying user', PAYING],
    ['a session still loading', undefined],
  ])('shows no cue for %s while one converts', async (_who, data) => {
    await renderFavorites(data);
    await convert(0);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
  });
});
