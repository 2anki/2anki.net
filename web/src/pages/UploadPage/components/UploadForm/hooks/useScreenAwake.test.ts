// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useScreenAwake } from './useScreenAwake';

function stubWakeLock(
  request: () => Promise<{ release: () => Promise<void> }>
) {
  Object.defineProperty(globalThis.navigator, 'wakeLock', {
    value: { request },
    configurable: true,
  });
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    value: state,
    configurable: true,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  Reflect.deleteProperty(globalThis.navigator, 'wakeLock');
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useScreenAwake', () => {
  it('asks for nothing while inactive', () => {
    const request = vi.fn();
    stubWakeLock(request);

    renderHook(() => useScreenAwake(false));

    expect(request).not.toHaveBeenCalled();
  });

  it('holds the screen awake while active and lets go when it ends', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ release });
    stubWakeLock(request);

    const { rerender } = renderHook(({ active }) => useScreenAwake(active), {
      initialProps: { active: true },
    });
    await waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
    expect(release).not.toHaveBeenCalled();

    rerender({ active: false });

    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  });

  it('asks again when the page comes back into view', async () => {
    const request = vi
      .fn()
      .mockResolvedValue({ release: vi.fn().mockResolvedValue(undefined) });
    stubWakeLock(request);
    renderHook(() => useScreenAwake(true));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    setVisibility('hidden');
    expect(request).toHaveBeenCalledTimes(1);
    setVisibility('visible');

    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  });

  it('does not ask twice while the first request is still pending', async () => {
    const request = vi.fn(() => new Promise<never>(() => {}));
    stubWakeLock(request);
    renderHook(() => useScreenAwake(true));

    setVisibility('hidden');
    setVisibility('visible');
    setVisibility('hidden');
    setVisibility('visible');

    expect(request).toHaveBeenCalledTimes(1);
  });

  it('lets go of a lock that arrives after the upload has ended', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    let grant: (sentinel: { release: typeof release }) => void = () => {};
    stubWakeLock(
      vi.fn(
        () =>
          new Promise<{ release: typeof release }>((resolve) => {
            grant = resolve;
          })
      )
    );
    const { unmount } = renderHook(() => useScreenAwake(true));

    unmount();
    grant({ release });

    await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  });

  it('asks again on the next return to the page after the browser refuses the lock', async () => {
    const request = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    stubWakeLock(request);

    renderHook(() => useScreenAwake(true));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    setVisibility('hidden');
    setVisibility('visible');

    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  });

  it('listens for nothing in a browser without the wake lock', () => {
    const listen = vi.spyOn(document, 'addEventListener');

    renderHook(() => useScreenAwake(true));

    expect(
      listen.mock.calls.filter(([type]) => type === 'visibilitychange')
    ).toEqual([]);
    listen.mockRestore();
  });
});
