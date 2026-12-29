import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ListSearchResults from './ListSearchResults';
import NotionObject from '../../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: mockConvert }),
}));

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
