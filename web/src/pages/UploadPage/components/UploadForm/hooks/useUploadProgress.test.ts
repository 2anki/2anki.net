// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUploadProgress } from './useUploadProgress';

const MB = 1024 * 1024;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

function sendFor(
  result: { current: ReturnType<typeof useUploadProgress> },
  seconds: number,
  bytesPerSecond: number,
  totalBytes: number,
  alreadySent = 0
) {
  for (let second = 1; second <= seconds; second += 1) {
    act(() => {
      vi.advanceTimersByTime(1000);
      result.current.report({
        sentBytes: alreadySent + second * bytesPerSecond,
        totalBytes,
      });
    });
  }
}

describe('useUploadProgress', () => {
  it('shows nothing before an upload begins', () => {
    const { result } = renderHook(() => useUploadProgress());

    expect(result.current.view).toBeNull();
    expect(result.current.wasShown).toBe(false);
  });

  it('shows the progress of a slow upload as it is reported', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));

    sendFor(result, 4, MB / 2, 10 * MB);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(result.current.view).toMatchObject({
      percent: 20,
      sentBytes: 2 * MB,
      totalBytes: 10 * MB,
    });
    expect(result.current.wasShown).toBe(true);
  });

  it('keeps the same view while nothing it shows has changed', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));
    sendFor(result, 3, MB, 10 * MB);
    act(() => {
      vi.advanceTimersByTime(10_500);
    });
    const shown = result.current.view;
    expect(shown).toMatchObject({ percent: 30, stalled: true });

    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(result.current.view).toBe(shown);
  });

  it('uses the size the browser reports over the size of the files', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));

    sendFor(result, 2, MB, 20 * MB);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(result.current.view).toMatchObject({
      percent: 10,
      totalBytes: 20 * MB,
    });
  });

  it('clears the view the moment the last byte is sent, and remembers it was shown', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(4 * MB));
    sendFor(result, 3, MB, 4 * MB);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.view).toMatchObject({ percent: 75 });

    act(() => result.current.report({ sentBytes: 4 * MB, totalBytes: 4 * MB }));

    expect(result.current.view).toBeNull();
    expect(result.current.wasShown).toBe(true);
  });

  it('never shows an upload that finishes quickly', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(MB));

    act(() => {
      vi.advanceTimersByTime(600);
      result.current.report({ sentBytes: MB, totalBytes: MB });
      vi.advanceTimersByTime(5000);
    });

    expect(result.current.view).toBeNull();
    expect(result.current.wasShown).toBe(false);
  });

  it('notices a stall without a new report arriving', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));
    sendFor(result, 3, MB, 10 * MB);

    act(() => {
      vi.advanceTimersByTime(10_500);
    });

    expect(result.current.view).toMatchObject({ stalled: true });
  });

  it('stops showing and stops refreshing when the upload ends', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));
    sendFor(result, 3, MB, 10 * MB);

    act(() => result.current.end());
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(result.current.view).toBeNull();
    expect(result.current.wasShown).toBe(false);
    expect(result.current.current()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('forgets the previous upload when the next one begins', () => {
    const { result } = renderHook(() => useUploadProgress());
    act(() => result.current.begin(10 * MB));
    sendFor(result, 3, MB, 10 * MB);
    act(() => result.current.end());

    act(() => result.current.begin(5 * MB));

    expect(result.current.view).toBeNull();
    expect(result.current.wasShown).toBe(false);
  });
});
