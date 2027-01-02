import { useSyncExternalStore } from 'react';

// 'locked': the zone waits for a file but shows the monthly limit wall, which
// only a conversion the free AI credits pay for may step past.
export type UploadZoneActivity = 'absent' | 'idle' | 'busy' | 'locked';

export function zoneActivityOf(
  idle: boolean,
  locked: boolean
): UploadZoneActivity {
  if (idle) return 'idle';
  return locked ? 'locked' : 'busy';
}

let current: UploadZoneActivity = 'absent';
const listeners = new Set<() => void>();

export function reportUploadZoneActivity(activity: UploadZoneActivity): void {
  if (current === activity) return;
  current = activity;
  for (const listener of listeners) listener();
}

export function readUploadZoneActivity(): UploadZoneActivity {
  return current;
}

export function subscribeUploadZoneActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUploadZoneActivity(): UploadZoneActivity {
  return useSyncExternalStore(
    subscribeUploadZoneActivity,
    readUploadZoneActivity,
    readUploadZoneActivity
  );
}
