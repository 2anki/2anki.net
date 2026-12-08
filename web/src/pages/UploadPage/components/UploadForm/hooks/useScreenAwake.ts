import { useEffect } from 'react';

// A phone that dims and locks mid-upload suspends the page and drops the
// connection, so the screen is held awake while bytes are still going out.
// Browsers without the Wake Lock API, or that refuse it, behave as before.
export function useScreenAwake(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const wakeLock = globalThis.navigator?.wakeLock;
    if (wakeLock == null) return;
    let sentinel: WakeLockSentinel | null = null;
    let asking = false;
    let stopped = false;
    const acquire = async () => {
      if (stopped || asking || document.visibilityState !== 'visible') return;
      asking = true;
      try {
        const held = await wakeLock.request('screen');
        if (stopped) {
          void held.release().catch(() => undefined);
          return;
        }
        sentinel = held;
      } catch {
        sentinel = null;
      } finally {
        asking = false;
      }
    };
    const reacquireWhenVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', reacquireWhenVisible);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', reacquireWhenVisible);
      void sentinel?.release().catch(() => undefined);
    };
  }, [active]);
}
