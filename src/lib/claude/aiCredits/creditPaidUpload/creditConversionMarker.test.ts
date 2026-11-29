import { vi } from 'vitest';
import {
  creditMarkerHeld,
  releaseCreditMarker,
  resetCreditMarkers,
  takeCreditMarker,
} from './creditConversionMarker';
import { CREDIT_MARKER_MAX_AGE_MS } from './creditConversionMarker';

beforeEach(() => {
  resetCreditMarkers();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-25T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the gift marker', () => {
  it('lets one conversion per account hold it', () => {
    const first = takeCreditMarker(9);

    expect(first).not.toBeNull();
    expect(takeCreditMarker(9)).toBeNull();
    expect(takeCreditMarker(10)).not.toBeNull();
  });

  it('is free again once released', () => {
    releaseCreditMarker(takeCreditMarker(9));

    expect(takeCreditMarker(9)).not.toBeNull();
  });

  it('can be taken over once it is older than the longest a conversion runs', () => {
    takeCreditMarker(9);

    vi.advanceTimersByTime(CREDIT_MARKER_MAX_AGE_MS - 1);
    expect(takeCreditMarker(9)).toBeNull();

    vi.advanceTimersByTime(1);
    expect(takeCreditMarker(9)).not.toBeNull();
  });

  it('tells whether a conversion holds it, until it is released or too old', () => {
    expect(creditMarkerHeld(9)).toBe(false);
    const marker = takeCreditMarker(9);
    expect(creditMarkerHeld(9)).toBe(true);
    expect(creditMarkerHeld(10)).toBe(false);

    releaseCreditMarker(marker);
    expect(creditMarkerHeld(9)).toBe(false);

    takeCreditMarker(9);
    vi.advanceTimersByTime(CREDIT_MARKER_MAX_AGE_MS);
    expect(creditMarkerHeld(9)).toBe(false);
  });

  it('is not cleared by a conversion that outlived it and finishes later', () => {
    const stale = takeCreditMarker(9);
    vi.advanceTimersByTime(CREDIT_MARKER_MAX_AGE_MS);
    const current = takeCreditMarker(9);

    releaseCreditMarker(stale);

    expect(current).not.toBeNull();
    expect(takeCreditMarker(9)).toBeNull();
  });
});
