import { renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { useDropSearchParam } from './useDropSearchParam';

function renderAt(entry: {
  pathname: string;
  search: string;
  hash?: string;
  state?: unknown;
}) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
  );
  return renderHook(
    () => {
      useDropSearchParam('title');
      return useLocation();
    },
    { wrapper }
  );
}

describe('useDropSearchParam', () => {
  it('removes the param and keeps the other params, the hash and the state', async () => {
    const { result } = renderAt({
      pathname: '/card-options',
      search: '?pageId=p&title=Secret+page&returnTo=%2Fnotion',
      hash: '#pages',
      state: { pageTitle: 'Kept title' },
    });

    await waitFor(() =>
      expect(result.current.search).toBe('?pageId=p&returnTo=%2Fnotion')
    );
    expect(result.current.pathname).toBe('/card-options');
    expect(result.current.hash).toBe('#pages');
    expect(result.current.state).toEqual({ pageTitle: 'Kept title' });
  });

  it('leaves an empty query string when the param was the only one', async () => {
    const { result } = renderAt({
      pathname: '/rules/page-abc',
      search: '?title=Secret+page',
    });

    await waitFor(() => expect(result.current.search).toBe(''));
    expect(result.current.pathname).toBe('/rules/page-abc');
  });

  it('does not navigate when the param is absent', () => {
    const { result } = renderAt({
      pathname: '/rules/page-abc',
      search: '?returnTo=%2Fnotion',
    });

    expect(result.current.search).toBe('?returnTo=%2Fnotion');
    expect(result.current.key).toBe('default');
  });
});
