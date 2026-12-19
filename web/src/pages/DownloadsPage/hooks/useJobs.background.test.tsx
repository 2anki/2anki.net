import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import useJobs from './useJobs';
import Backend from '../../../lib/backend';

vi.mock('../../../lib/analytics/track', () => ({ track: vi.fn() }));

function makeMockBackend(): Backend {
  return {
    getJobs: vi.fn().mockResolvedValue([]),
    deleteJob: vi.fn(),
    restartClaudeJob: vi.fn(),
    convert: vi.fn(),
  } as unknown as Backend;
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useJobs in a tab opened in the background', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('does not fetch on mount while hidden, then fetches when the tab is shown', async () => {
    setVisibility('hidden');
    const backend = makeMockBackend();

    renderHook(() => useJobs(backend, vi.fn()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(backend.getJobs).not.toHaveBeenCalled();

    await act(async () => {
      setVisibility('visible');
      await Promise.resolve();
    });
    expect(backend.getJobs).toHaveBeenCalledTimes(1);
  });
});
