import { describe, expect, it } from 'vitest';

import { changelog } from './index';

describe('changelog loader', () => {
  it('loads at least one entry from the per-file JSON store', () => {
    expect(changelog.length).toBeGreaterThan(0);
  });

  it('has unique ids', () => {
    const ids = new Set<string>();
    for (const entry of changelog) {
      expect(ids.has(entry.id)).toBe(false);
      ids.add(entry.id);
    }
  });

  it('no longer lists the removed deck-sharing survey', () => {
    expect(changelog.map((entry) => entry.id)).not.toContain(
      '2026-10-05-deck-distribution-intent'
    );
  });

  it('sorts by id descending', () => {
    for (let i = 1; i < changelog.length; i += 1) {
      expect(changelog[i - 1].id >= changelog[i].id).toBe(true);
    }
  });

  it('lists the Google recoveries above the Google outage notice from the same day', () => {
    const googleIds = changelog
      .map((entry) => entry.id)
      .filter((id) => id.startsWith('2026-12-24-google-'));

    expect(googleIds).toEqual([
      '2026-12-24-google-3-drive-back',
      '2026-12-24-google-2-signin-back',
      '2026-12-24-google-1-outage-notice',
    ]);
  });

  it('every entry has a valid date and type', () => {
    const validTypes = new Set(['feature', 'fix', 'style']);
    for (const entry of changelog) {
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(validTypes.has(entry.type)).toBe(true);
      expect(entry.title.length).toBeGreaterThan(0);
    }
  });

  it('no longer lists the removed confirm-email card', () => {
    expect(changelog.map((entry) => entry.id)).not.toContain(
      '2026-10-09-confirm-email-at-first-deck'
    );
  });

  it('no longer lists the retired Day Pass credit toward the Semester Pass', () => {
    expect(changelog.map((entry) => entry.id)).not.toContain(
      '2026-11-12-day-pass-semester-credit'
    );
  });
});
