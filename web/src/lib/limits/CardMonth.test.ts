import { describe, expect, it } from 'vitest';
import { nextCardReset, formatCardReset } from './CardMonth';

describe('Monthly card reset', () => {
  it.each([
    ['Asia/Tokyo', '2027-01-31T15:30:00Z', 'Feb 1', '9:00 AM'],
    ['America/Los_Angeles', '2027-01-31T23:30:00Z', 'Jan 31', '4:00 PM'],
    ['America/Los_Angeles', '2027-02-01T00:30:00Z', 'Feb 28', '4:00 PM'],
  ])(
    'uses the first of the UTC month in %s at %s',
    (zone, instant, day, time) => {
      const date = nextCardReset(new Date(instant));
      const label = formatCardReset(date, 'en', zone).replace(/\s/g, ' ');
      expect(label).toContain(day);
      expect(label).toContain(time);
    }
  );
});
