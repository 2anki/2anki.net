import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchesMediaQuery, useMediaQuery } from './useMediaQuery';

function stubMatchMedia(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  return {
    change(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

describe('useMediaQuery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('follows the query as the viewport crosses it', () => {
    const viewport = stubMatchMedia(false);
    const { result } = renderHook(() => useMediaQuery('(min-width: 940px)'));
    expect(result.current).toBe(false);

    act(() => viewport.change(true));

    expect(result.current).toBe(true);
  });

  it('reads as not matching where the browser has no matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);

    expect(matchesMediaQuery('(min-width: 940px)')).toBe(false);
  });
});
