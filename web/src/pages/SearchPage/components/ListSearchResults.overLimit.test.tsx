import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ListSearchResults from './ListSearchResults';
import NotionObject from '../../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: mockConvert, getJobs: mockGetJobs }),
}));

const FAST_POLL_MS = 5000;

const pages: NotionObject[] = [
  {
    object: 'page',
    id: 'page-first',
    title: 'Cell Biology',
    url: 'https://notion.so/page-first',
    isFavorite: false,
  },
];

function renderList(freePlan: boolean | undefined) {
  render(
    <MemoryRouter>
      <ListSearchResults
        results={pages}
        setFavorites={vi.fn()}
        setError={vi.fn()}
        freePlan={freePlan}
      />
    </MemoryRouter>
  );
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

describe('ListSearchResults job status checks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockGetJobs.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never asks a free user over the monthly limit for job status', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({ reason: 'monthly_limit', code: 'monthly_limit' }),
    });
    renderList(true);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Convert to Anki',
        description: 'Cell Biology',
      })
    );
    await advance(0);
    expect(mockConvert).toHaveBeenCalledTimes(1);

    await advance(FAST_POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });

  it('never asks a list that does not know the plan before anything converts', async () => {
    renderList(undefined);

    await advance(FAST_POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });
});
