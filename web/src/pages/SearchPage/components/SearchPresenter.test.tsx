import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type NotionObject from '../../../lib/interfaces/NotionObject';
import SearchPresenter from './SearchPresenter';

vi.mock('../helpers/useFavorites', () => ({
  default: () => [[], vi.fn()],
}));

const mockConvert = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: mockConvert }),
}));

const SHARING_HELP =
  'Showing top-level pages shared with 2anki. Missing a page? Check your Notion sharing settings.';

const sharedPage: NotionObject = {
  id: 'page-1',
  title: 'A shared page',
  object: 'page',
  url: 'https://notion.so/page-1',
};

function renderPresenter(overrides: {
  searchQuery: string;
  myPages: NotionObject[];
  freePlan?: boolean;
  inProgress?: boolean;
}) {
  return render(
    <MemoryRouter>
      <SearchPresenter
        inProgress={overrides.inProgress ?? false}
        myPages={overrides.myPages}
        setSearchQuery={vi.fn()}
        searchQuery={overrides.searchQuery}
        triggerSearch={vi.fn()}
        setError={vi.fn()}
        workSpace={null}
        isLoggedIn
        freePlan={overrides.freePlan ?? false}
      />
    </MemoryRouter>
  );
}

describe('SearchPresenter sharing note', () => {
  it('shows that a search is pending instead of reporting no matches', () => {
    renderPresenter({ searchQuery: 'shared', myPages: [], inProgress: true });
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByText(/No pages match/)).not.toBeInTheDocument();
  });

  it('explains the list when the box is empty and pages are shown', () => {
    renderPresenter({ searchQuery: '', myPages: [sharedPage] });

    expect(screen.getByText(SHARING_HELP)).toBeInTheDocument();
  });

  it('stays out of the way once the user types a search', () => {
    renderPresenter({ searchQuery: 'shared', myPages: [sharedPage] });

    expect(screen.queryByText(SHARING_HELP)).not.toBeInTheDocument();
  });

  it('leaves the empty state to explain itself when nothing is shared', () => {
    renderPresenter({ searchQuery: '', myPages: [] });

    expect(screen.queryByText(SHARING_HELP)).not.toBeInTheDocument();
  });
});

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">{`${location.pathname}${location.search}`}</div>
  );
}

function renderTypingPresenter(initialEntry: string) {
  const setSearchQuery = vi.fn();
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SearchPresenter
        inProgress={false}
        myPages={[]}
        setSearchQuery={setSearchQuery}
        searchQuery=""
        triggerSearch={vi.fn()}
        setError={vi.fn()}
        workSpace={null}
        isLoggedIn
        freePlan={false}
      />
      <LocationProbe />
    </MemoryRouter>
  );
  return { setSearchQuery };
}

describe('SearchPresenter search query and the URL', () => {
  it('keeps what the user types out of the URL', () => {
    const { setSearchQuery } = renderTypingPresenter('/notion');

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Organic Chemistry' },
    });

    expect(setSearchQuery).toHaveBeenCalledWith('Organic Chemistry');
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/notion$/);
  });

  it('drops a query an old link left in the URL once the user types', () => {
    renderTypingPresenter('/notion?q=Organic+Chemistry');

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Pharmacology' },
    });

    expect(screen.getByTestId('location')).toHaveTextContent(/^\/notion$/);
  });
});

describe('SearchPresenter one conversion at a time', () => {
  it('passes the free plan to the list, so the other pages show the cue', async () => {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    renderPresenter({
      searchQuery: '',
      myPages: [sharedPage, { ...sharedPage, id: 'page-2', url: 'u-2' }],
      freePlan: true,
    });

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Convert to Anki' })[0]
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Free plan: 1 conversion at a time\./)
      ).toBeInTheDocument();
    });
  });
});
