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

describe('ListSearchResults checks the running deck when the tab is shown again', () => {
  const CUE =
    'Free plan: 1 conversion at a time. Convert this page once your current deck is ready.';
  const POLL_MS = 5000;
  const pages: NotionObject[] = [
    {
      object: 'page',
      id: 'page-first',
      title: 'Cell Biology',
      url: 'https://notion.so/page-first',
      isFavorite: false,
    },
    {
      object: 'page',
      id: 'page-second',
      title: 'Organic Chemistry',
      url: 'https://notion.so/page-second',
      isFavorite: false,
    },
  ];

  function setVisibility(state: 'hidden' | 'visible') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
  }

  async function advance(ms: number) {
    await act(() => vi.advanceTimersByTimeAsync(ms));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('clears the cue right after the tab becomes visible once the deck is done', async () => {
    render(
      <MemoryRouter>
        <ListSearchResults
          results={pages}
          setFavorites={vi.fn()}
          setError={vi.fn()}
          freePlan
        />
      </MemoryRouter>
    );
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[0]
    );
    await advance(0);
    setVisibility('hidden');
    await advance(POLL_MS * 3);
    expect(mockGetJobs).not.toHaveBeenCalled();
    expect(screen.getByText(CUE)).toBeInTheDocument();

    setVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(0);

    expect(mockGetJobs).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
  });
});
