import { afterEach, describe, expect, it } from 'vitest';

import { formatGiftDay } from './formatGiftDate';

const CLOSES_AT = '2026-12-04T20:00:00.000Z';
const originalTimeZone = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTimeZone;
});

describe('formatGiftDay', () => {
  it.each(['Asia/Tokyo', 'America/Los_Angeles', 'UTC'])(
    'names the published end date for a visitor in %s',
    (timeZone) => {
      process.env.TZ = timeZone;

      expect(formatGiftDay(CLOSES_AT, 'en')).toBe('4 December');
    }
  );

  it('names the same day in the visitor language', () => {
    process.env.TZ = 'Asia/Tokyo';

    expect(formatGiftDay(CLOSES_AT, 'de')).toBe('4. Dezember');
  });
});
