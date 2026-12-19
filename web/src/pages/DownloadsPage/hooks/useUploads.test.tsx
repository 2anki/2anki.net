import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import useUploads from './useUploads';
import Backend from '../../../lib/backend';
import UserUpload from '../../../lib/interfaces/UserUpload';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function upload(key: string): UserUpload {
  return { key, filename: 'deck.apkg' } as unknown as UserUpload;
}

function makeBackend(): Backend {
  return {
    getUploads: vi.fn(async () => [upload('a.apkg')]),
    deleteUpload: vi.fn(),
  } as unknown as Backend;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe('useUploads polling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('loads the uploads on mount', async () => {
    const backend = makeBackend();
    const { result } = renderHook(() => useUploads(backend));
    await flush();

    expect(result.current.loading).toBe(false);
    expect(result.current.uploads).toEqual([upload('a.apkg')]);
  });

  it('stops polling while the tab is hidden and fetches at once when it returns', async () => {
    const backend = makeBackend();
    renderHook(() => useUploads(backend));
    await flush();

    act(() => setVisibility('hidden'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60000);
    });
    expect(backend.getUploads).toHaveBeenCalledTimes(1);

    await act(async () => {
      setVisibility('visible');
      await Promise.resolve();
    });
    expect(backend.getUploads).toHaveBeenCalledTimes(2);
  });

  it('keeps the same uploads array when a poll returns the same uploads', async () => {
    const backend = makeBackend();
    const { result } = renderHook(() => useUploads(backend));
    await flush();
    const firstUploads = result.current.uploads;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });

    expect(backend.getUploads).toHaveBeenCalledTimes(2);
    expect(result.current.uploads).toBe(firstUploads);
  });

  it('takes a changed list from the next poll', async () => {
    const backend = makeBackend();
    vi.mocked(backend.getUploads)
      .mockResolvedValueOnce([upload('a.apkg')])
      .mockResolvedValue([upload('a.apkg'), upload('b.apkg')]);
    const { result } = renderHook(() => useUploads(backend));
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });

    expect(result.current.uploads).toEqual([
      upload('a.apkg'),
      upload('b.apkg'),
    ]);
  });
});
