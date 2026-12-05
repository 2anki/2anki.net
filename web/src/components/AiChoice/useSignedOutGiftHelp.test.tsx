import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiGiftStatus } from '../../lib/backend/aiGift';
import { useSignedOutGiftHelp } from './useSignedOutGiftHelp';

const GIFT_OPEN: AiGiftStatus = {
  state: 'open',
  credits: 100,
  hasCredits: false,
  validDays: 7,
  endsAt: '2027-01-02T12:00:00.000Z',
  claimsCloseAt: '2026-12-31T12:00:00.000Z',
  feedbackDue: false,
};

function helpFor(gift: AiGiftStatus | null, localsLoaded: boolean) {
  return renderHook(() => useSignedOutGiftHelp(gift, localsLoaded)).result
    .current;
}

describe('useSignedOutGiftHelp', () => {
  afterEach(() => {
    globalThis.localStorage.clear();
  });

  it('names the credits and the day new grants stop while the gift is open', () => {
    expect(helpFor(GIFT_OPEN, true)).toBe(
      'For notes without headings or toggles. Holiday special until 31 December, free with an account: 100 credits, one gift per account.'
    );
  });

  it('falls back to the credits end from a server that sends no claim date', () => {
    const { claimsCloseAt: _omitted, ...fromOlderServer } = GIFT_OPEN as {
      claimsCloseAt?: string;
    } & AiGiftStatus;

    expect(helpFor(fromOlderServer as AiGiftStatus, true)).toBe(
      'For notes without headings or toggles. Holiday special until 2 January, free with an account: 100 credits, one gift per account.'
    );
  });

  it.each<[string, AiGiftStatus]>([
    ['closed', { state: 'closed', feedbackDue: false }],
    ['full', { state: 'full', feedbackDue: false }],
  ])('leaves the sample line in place when the gift is %s', (_state, gift) => {
    expect(helpFor(gift, true)).toBeUndefined();
  });

  it('leaves the sample line in place for a signed-out pass holder', () => {
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');

    expect(helpFor(GIFT_OPEN, true)).toBeUndefined();
  });

  it('keeps the line empty until the session is known', () => {
    expect(helpFor(GIFT_OPEN, false)).toBeNull();
  });

  it('keeps the line empty when no gift status is given, as for a signed-in account', () => {
    expect(helpFor(null, true)).toBeNull();
  });
});
