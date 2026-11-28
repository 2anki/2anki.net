import { describe, expect, it } from 'vitest';
import { zoneActivityOf } from './uploadZoneActivity';

describe('zoneActivityOf', () => {
  it.each([
    [true, false, 'idle'],
    [false, true, 'locked'],
    [false, false, 'busy'],
  ] as const)('reads idle %s and locked %s as %s', (idle, locked, activity) => {
    expect(zoneActivityOf(idle, locked)).toBe(activity);
  });
});
