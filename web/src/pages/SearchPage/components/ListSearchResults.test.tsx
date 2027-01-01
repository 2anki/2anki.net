import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ListSearchResults from './ListSearchResults';
import NotionObject from '../../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
const mockDeleteFavorite = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    convert: mockConvert,
    getJobs: mockGetJobs,
    deleteFavorite: mockDeleteFavorite,
  }),
}));

describe('Refreshing a Notion result', () => {
  it('uses each server star value for the same page while preserving a queued conversion', async () => {
    const page = {
      id: 'page-first',
      object: 'page',
      title: 'Biology',
      url: '',
    };
    const result = (isFavorite: boolean) => (
      <MemoryRouter>
        <ListSearchResults
          results={[{ ...page, isFavorite }]}
          setFavorites={vi.fn()}
          setError={vi.fn()}
        />
      </MemoryRouter>
    );
    mockConvert.mockResolvedValueOnce({
      status: 202,
      json: async () => ({ jobId: 1 }),
    });
    mockDeleteFavorite.mockResolvedValueOnce(true);
    const { rerender } = render(result(false));
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));
    await screen.findByText(/Added to My decks/);

    rerender(result(true));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove from favorites',
        pressed: true,
      })
    );
    expect(mockDeleteFavorite).toHaveBeenCalledWith('page-first');
    await screen.findByRole('button', {
      name: 'Favorite this page',
      pressed: false,
    });

    rerender(result(true));
    expect(
      screen.getByRole('button', {
        name: 'Remove from favorites',
        pressed: true,
      })
    ).toBeEnabled();
    expect(screen.getByRole('button', { name: 'In progress' })).toBeDisabled();
  });
});

describe('ListSearchResults Hotjar suppression', () => {
  it('suppresses the empty-state headline when it includes a workspace name', () => {
    render(
      <ListSearchResults
        results={[]}
        setFavorites={vi.fn()}
        setError={vi.fn()}
        workSpace="Pristine’s Notion"
      />
    );

    expect(
      screen.getByText('No pages found in “Pristine’s Notion”')
    ).toHaveAttribute('data-hj-suppress');
  });
});

describe('ListSearchResults one conversion at a time on the free plan', () => {
  const CUE =
    'Free plan: 1 conversion at a time. Convert this page once your current deck is ready.';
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

  beforeEach(() => {
    mockConvert.mockReset();
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
  });

  function renderList(freePlan: boolean | undefined) {
    return render(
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

  async function startFirstConversion() {
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[0]
    );
    await waitFor(() => {
      expect(screen.getByText(/Added to My decks/)).toBeInTheDocument();
    });
  }

  it('shows the cue on the other pages before they are clicked while one converts', async () => {
    renderList(true);

    await startFirstConversion();

    const secondConvert = screen.getByRole('button', {
      name: 'Convert to Anki',
    });
    expect(screen.getByText(CUE)).toBeInTheDocument();
    expect(secondConvert).toHaveAccessibleDescription(CUE);
    expect(mockConvert).toHaveBeenCalledTimes(1);
  });

  it('shows no cue on the free plan before anything converts', () => {
    renderList(true);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
  });

  it.each([
    ['a paying user', false],
    ['a list that does not know the plan', undefined],
  ])('shows no cue for %s while one converts', async (_who, freePlan) => {
    renderList(freePlan);

    await startFirstConversion();

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
  });

  it('shows the cue on every page, the refused one too, after a page is refused for one at a time', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      }),
    });
    renderList(true);

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[0]
    );

    await waitFor(() => {
      expect(screen.getAllByText(CUE)).toHaveLength(pages.length);
    });
  });
});

describe('ListSearchResults clears the free plan cue once the running deck is finished', () => {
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
  const accepted = {
    status: 202,
    json: async () => ({ jobId: 1, restarted: false }),
  };
  const refused = {
    status: 402,
    json: async () => ({
      reason: 'free_plan_one_at_a_time',
      code: 'free_plan_one_at_a_time',
    }),
  };
  const jobsWith = (status: string) => [
    { id: 1, object_id: 'page-first', status },
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockConvert.mockResolvedValue(accepted);
    mockGetJobs.mockResolvedValue(jobsWith('started'));
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  function renderList(freePlan: boolean | undefined) {
    return render(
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

  async function clickConvert(index: number) {
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[index]
    );
    await advance(0);
  }

  it.each(['done', 'failed', 'cancelled', 'interrupted'])(
    'removes the cue without a reload once the running deck is %s',
    async (terminal) => {
      renderList(true);
      await clickConvert(0);
      expect(screen.getByText(CUE)).toBeInTheDocument();

      await advance(POLL_MS);
      expect(screen.getByText(CUE)).toBeInTheDocument();

      mockGetJobs.mockResolvedValue(jobsWith(terminal));
      await advance(POLL_MS);

      expect(screen.queryByText(CUE)).not.toBeInTheDocument();
      expect(mockGetJobs).toHaveBeenCalledTimes(2);
    }
  );

  it('stops asking for job status once the running deck is finished', async () => {
    mockGetJobs.mockResolvedValue(jobsWith('done'));
    renderList(true);
    await clickConvert(0);

    await advance(POLL_MS * 4);

    expect(mockGetJobs).toHaveBeenCalledTimes(1);
  });

  it('removes the cue from a refused page and lets it convert again', async () => {
    mockConvert.mockResolvedValue(refused);
    renderList(true);
    await clickConvert(1);
    expect(screen.getAllByText(CUE)).toHaveLength(pages.length);

    mockGetJobs.mockResolvedValue([]);
    await advance(POLL_MS);
    expect(screen.queryByText(CUE)).not.toBeInTheDocument();

    mockConvert.mockResolvedValue(accepted);
    await clickConvert(1);

    expect(mockConvert).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Added to My decks/)).toBeInTheDocument();
  });

  it('keeps the cue while a status check fails', async () => {
    renderList(true);
    await clickConvert(0);

    mockGetJobs.mockRejectedValue(Object.assign(new Error('x'), { status: 0 }));
    await advance(POLL_MS);

    expect(screen.getByText(CUE)).toBeInTheDocument();
  });

  it('does not ask for job status while the tab is hidden', async () => {
    renderList(true);
    await clickConvert(0);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });

    await advance(POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });

  it('stops asking for job status when the list unmounts', async () => {
    const { unmount } = renderList(true);
    await clickConvert(0);

    unmount();
    await advance(POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });

  it.each([
    ['a paying user', false],
    ['a list that does not know the plan', undefined],
  ])(
    'asks %s for job status only until its own deck is finished, with no cue',
    async (_who, freePlan) => {
      renderList(freePlan);
      await clickConvert(0);

      await advance(POLL_MS);
      expect(mockGetJobs).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(CUE)).not.toBeInTheDocument();

      mockGetJobs.mockResolvedValue(jobsWith('done'));
      await advance(POLL_MS * 4);

      expect(mockGetJobs).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(CUE)).not.toBeInTheDocument();
    }
  );

  it('never asks for job status before anything converts', async () => {
    renderList(true);

    await advance(POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });
});
