import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ErrorHandlerType } from '../../../components/errors/helpers/getErrorMessage';

import Backend from '../../../lib/backend';
import { useDropSearchParam } from '../../../lib/navigation/useDropSearchParam';
import NotionObject from '../../../lib/interfaces/NotionObject';

export const QUERY_KEY = 'q';
export const SESSION_STORAGE_KEY = 'search-query';
interface SearchQuery {
  isLoading: boolean;
  myPages: NotionObject[];
  inProgress: boolean;
  triggerSearch: (force: boolean) => void;
  onFavoriteChange: (id: string, favorite: boolean) => void;
  setSearchQuery: (value: string) => void;
  searchQuery: string;
}

const DEBOUNCE_MS = 600;

export default function useSearchQuery(
  backend: Backend,
  setError: ErrorHandlerType
): SearchQuery {
  const location = useLocation();

  const [searchQuery, setSearchQuery] = useState<string>(() => {
    const queryFromUrl = new URLSearchParams(location.search).get(QUERY_KEY);
    if (queryFromUrl != null && queryFromUrl !== '') {
      sessionStorage.setItem(SESSION_STORAGE_KEY, queryFromUrl);
      return queryFromUrl;
    }
    return sessionStorage.getItem(SESSION_STORAGE_KEY) || '';
  });
  useDropSearchParam(QUERY_KEY);
  const currentQuery = useRef(searchQuery);

  // The server reads favorites before fetching the Notion pages. A star
  // saved during that fetch is newer than the returned page's flag.
  const pendingStars = useRef<Map<string, boolean> | null>(null);
  const [myPages, setMyPages] = useState<NotionObject[]>([]);
  const [inProgress, setInProgress] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const onFavoriteChange = useCallback((id: string, favorite: boolean) => {
    pendingStars.current?.set(id, favorite);
    setMyPages((pages) =>
      pages.map((page) =>
        page.id === id ? { ...page, isFavorite: favorite } : page
      )
    );
  }, []);

  const updateSearchQuery = useCallback((value: string) => {
    currentQuery.current = value;
    pendingStars.current = null;
    setSearchQuery(value);
    setMyPages([]);
    setInProgress(true);
    sessionStorage.setItem(SESSION_STORAGE_KEY, value);
  }, []);
  const triggerSearch = useCallback(() => {
    const requestedQuery = searchQuery;
    const stars = new Map<string, boolean>();
    pendingStars.current = stars;
    const isStale = () =>
      currentQuery.current !== requestedQuery || pendingStars.current !== stars;
    setInProgress(true);
    const request =
      requestedQuery.trim() === ''
        ? backend.searchTopLevelPages('')
        : backend.search(requestedQuery);
    request
      .then((results) => {
        if (isStale()) return;
        pendingStars.current = null;
        setMyPages(
          results.map((page) =>
            stars.has(page.id)
              ? { ...page, isFavorite: stars.get(page.id) }
              : page
          )
        );
        setInProgress(false);
        setIsLoading(false);
      })
      .catch((error) => {
        if (isStale()) return;
        pendingStars.current = null;
        setError(error);
        setIsLoading(false);
        setInProgress(false);
      });
  }, [searchQuery]);

  useEffect(() => {
    setIsLoading(true);
    triggerSearch();
  }, []);

  useEffect(() => {
    const timeout = setTimeout(() => {
      triggerSearch();
    }, DEBOUNCE_MS);
    return () => clearTimeout(timeout);
  }, [searchQuery, triggerSearch]);

  return {
    myPages,
    inProgress,
    triggerSearch,
    onFavoriteChange,
    isLoading,
    setSearchQuery: updateSearchQuery,
    searchQuery,
  };
}
