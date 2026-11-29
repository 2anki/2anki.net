import { vi } from 'vitest';
import { giftWouldPayForUpload } from './giftPaysForUpload';
import {
  resetCreditMarkers,
  takeCreditMarker,
} from '../creditPaidUpload/creditConversionMarker';
import type { AiGiftGrant } from './giftBalance';

const NOW = new Date('2026-11-25T12:00:00.000Z');

const grant: AiGiftGrant = {
  id: 3,
  userId: 9,
  credits: 100,
  claimedAt: new Date('2026-11-25T10:00:00.000Z'),
  expiresAt: new Date('2026-11-27T10:00:00.000Z'),
};

function deps(
  overrides: {
    grant?: AiGiftGrant | null;
    spendUsd?: number;
  } = {}
) {
  return {
    gift: () => ({
      isEnabled: vi.fn(async () => true),
      findGrant: vi.fn(async () =>
        overrides.grant === undefined ? grant : overrides.grant
      ),
      giftCostSince: vi.fn(async () => overrides.spendUsd ?? 0),
      now: () => NOW,
      planSpent: vi.fn(async () => false),
      startGrant: vi.fn(async () => null),
    }),
  };
}

beforeEach(() => {
  resetCreditMarkers();
});

describe('giftWouldPayForUpload', () => {
  it('is true for an unexpired gift with credits and no gift conversion running, whatever the card count this month', async () => {
    expect(await giftWouldPayForUpload(9, deps())).toBe(true);
  });

  it('is false for an account with no grant yet, even while the gift could make one, so the default never makes a grant', async () => {
    expect(await giftWouldPayForUpload(9, deps({ grant: null }))).toBe(false);
  });

  it.each([
    ['no gift', deps({ grant: null })],
    [
      'an expired gift',
      deps({
        grant: { ...grant, expiresAt: new Date('2026-11-25T11:00:00.000Z') },
      }),
    ],
    ['a used-up gift', deps({ spendUsd: 100 })],
  ])('is false with %s', async (_case, readers) => {
    expect(await giftWouldPayForUpload(9, readers)).toBe(false);
  });

  it('is false while another gift conversion holds the account', async () => {
    takeCreditMarker(9);

    expect(await giftWouldPayForUpload(9, deps())).toBe(false);
  });

  describe('reading the running conversion by the readers clock', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('is false for a conversion taken just before the readers time, whatever the wall clock says', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
      takeCreditMarker(9, NOW.getTime() - 60_000);

      expect(await giftWouldPayForUpload(9, deps())).toBe(false);
    });

    it('is true once the readers clock is past the conversion marker lifetime', async () => {
      takeCreditMarker(9, NOW.getTime() - 2 * 60 * 60 * 1000);

      expect(await giftWouldPayForUpload(9, deps())).toBe(true);
    });
  });
});
