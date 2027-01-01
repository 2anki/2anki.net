import { act, renderHook, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import useSearchQuery, {
  QUERY_KEY,
  SESSION_STORAGE_KEY,
} from './useSearchQuery';
import type Backend from '../../../lib/backend';
import type NotionObject from '../../../lib/interfaces/NotionObject';

const mockBackend = {
  search: vi.fn(),
  searchTopLevelPages: vi.fn(),
} as unknown as Backend;

const mockSetError = vi.fn();

function renderSearchHook(search = '') {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter
      initialEntries={[
        { pathname: '/notion', search, state: { pageTitle: 'Kept title' } },
      ]}
    >
      {children}
    </MemoryRouter>
  );
  return renderHook(
    () => ({
      ...useSearchQuery(mockBackend, mockSetError),
      location: useLocation(),
    }),
    { wrapper }
  );
}

const notionPage = (id: string, title: string): NotionObject => ({
  id,
  title,
  object: 'page',
  url: '',
});

describe('useSearchQuery ?q= mount behaviour', () => {
  beforeEach(() => {
    mockBackend.search = vi.fn().mockResolvedValue([]);
    mockBackend.searchTopLevelPages = vi.fn().mockResolvedValue([]);
    mockSetError.mockClear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('seeds searchQuery from ?q= when present in the URL on mount', () => {
    const { result } = renderSearchHook(`?${QUERY_KEY}=Organic%20Chemistry`);

    expect(result.current.searchQuery).toBe('Organic Chemistry');
  });

  it('removes ?q= from the URL before any typing and keeps the other params and the state', async () => {
    const { result } = renderSearchHook(
      `?${QUERY_KEY}=Organic%20Chemistry&ref=nav`
    );

    await waitFor(() =>
      expect(result.current.location.search).toBe('?ref=nav')
    );
    expect(result.current.location.state).toEqual({ pageTitle: 'Kept title' });
    expect(result.current.searchQuery).toBe('Organic Chemistry');
  });

  it('saves a search seeded from ?q= so coming back restores it', () => {
    sessionStorage.setItem(SESSION_STORAGE_KEY, 'Pharmacology');

    renderSearchHook(`?${QUERY_KEY}=Organic%20Chemistry`);

    expect(sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe(
      'Organic Chemistry'
    );
  });

  it('falls back to sessionStorage when ?q= is absent', () => {
    sessionStorage.setItem(SESSION_STORAGE_KEY, 'Pharmacology');

    const { result } = renderSearchHook();

    expect(result.current.searchQuery).toBe('Pharmacology');
  });

  it('starts with an empty search box when ?q= and sessionStorage are absent', () => {
    const { result } = renderSearchHook();

    expect(result.current.searchQuery).toBe('');
  });
});

describe('useSearchQuery which endpoint answers', () => {
  const topLevelPages = [
    notionPage('top-1', 'First shared page'),
    notionPage('top-2', 'Second shared page'),
  ];

  beforeEach(() => {
    mockBackend.search = vi.fn().mockResolvedValue([]);
    mockBackend.searchTopLevelPages = vi.fn().mockResolvedValue(topLevelPages);
    mockSetError.mockClear();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('lists the top-level pages while the box is empty', async () => {
    const { result } = renderSearchHook();

    await waitFor(() => expect(result.current.myPages).toEqual(topLevelPages));

    expect(mockBackend.searchTopLevelPages).toHaveBeenCalledWith('');
    expect(mockBackend.search).not.toHaveBeenCalled();
  });

  it('runs the full title search once the user types', async () => {
    const typedMatch = [notionPage('typed-1', 'Pharmacology notes')];
    mockBackend.search = vi.fn().mockResolvedValue(typedMatch);
    const { result } = renderSearchHook();

    act(() => result.current.setSearchQuery('Pharmacology'));

    await waitFor(() => expect(result.current.myPages).toEqual(typedMatch), {
      timeout: 2000,
    });
    expect(mockBackend.search).toHaveBeenCalledWith('Pharmacology');
  });

  it('treats a box holding only spaces as empty', async () => {
    const { result } = renderSearchHook();

    act(() => result.current.setSearchQuery('   '));

    await waitFor(
      () => expect(mockBackend.searchTopLevelPages).toHaveBeenCalledTimes(2),
      { timeout: 2000 }
    );
    expect(mockBackend.search).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'keeps a star saved during a search (%s), then accepts a later refresh',
    async (favorite) => {
      const original = { ...notionPage('p', 'Biology'), isFavorite: !favorite };
      let finish: (pages: NotionObject[]) => void = () => {};
      mockBackend.searchTopLevelPages = vi
        .fn()
        .mockResolvedValueOnce([original])
        .mockImplementationOnce(
          () =>
            new Promise<NotionObject[]>((resolve) => {
              finish = resolve;
            })
        )
        .mockResolvedValue([original]);
      const { result } = renderSearchHook();
      await waitFor(() => expect(result.current.myPages).toEqual([original]));
      act(() => result.current.triggerSearch(false));
      act(() => result.current.onFavoriteChange('p', favorite));
      await act(async () => finish([{ ...original }]));
      expect(result.current.myPages[0].isFavorite).toBe(favorite);
      await act(async () => result.current.triggerSearch(false));
      expect(result.current.myPages[0].isFavorite).toBe(!favorite);
    }
  );

  it('ignores a typed search that finishes after the box was cleared', async () => {
    let finishTypedSearch: (pages: NotionObject[]) => void = () => {};
    mockBackend.search = vi.fn().mockReturnValue(
      new Promise<NotionObject[]>((resolve) => {
        finishTypedSearch = resolve;
      })
    );
    const { result } = renderSearchHook('?q=Pharmacology');

    act(() => result.current.setSearchQuery(''));
    await waitFor(() => expect(result.current.myPages).toEqual(topLevelPages), {
      timeout: 2000,
    });
    await act(async () => {
      finishTypedSearch([notionPage('late-1', 'Stale typed result')]);
    });

    expect(result.current.myPages).toEqual(topLevelPages);
  });
});

describe('useSearchQuery coming back to /notion', () => {
  afterEach(() => {
    sessionStorage.clear();
  });

  it('restores the last search and its results after visiting a rules page', async () => {
    const matches = [notionPage('typed-1', 'Pharmacology notes')];
    mockBackend.search = vi.fn().mockResolvedValue(matches);
    mockBackend.searchTopLevelPages = vi.fn().mockResolvedValue([]);
    const first = renderSearchHook();
    act(() => first.result.current.setSearchQuery('Pharmacology'));
    first.unmount();

    const back = renderSearchHook();

    expect(back.result.current.searchQuery).toBe('Pharmacology');
    await waitFor(() => expect(back.result.current.myPages).toEqual(matches));
    expect(mockBackend.search).toHaveBeenCalledWith('Pharmacology');
  });
});
