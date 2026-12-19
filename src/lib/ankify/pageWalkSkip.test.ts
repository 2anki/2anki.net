import {
  FULL_WALK_INTERVAL_MS,
  PAGE_EDIT_SAFETY_MARGIN_MS,
  PageWalkCheck,
  shouldSkipPageWalk,
} from './pageWalkSkip';

const NOW = new Date('2026-12-19T12:00:00Z').getTime();
const MINUTE = 60 * 1000;

const unchangedPagePoll = (
  overrides: Partial<PageWalkCheck> = {}
): PageWalkCheck => ({
  trigger: 'polling',
  objectType: 'page',
  pageLastEditedAt: new Date(NOW - 60 * MINUTE),
  lastError: null,
  fingerprint: 'deck-a|template-a',
  lastWalk: {
    startedAt: NOW - 5 * MINUTE,
    fingerprint: 'deck-a|template-a',
    readsOtherPages: false,
  },
  now: NOW,
  ...overrides,
});

describe('shouldSkipPageWalk', () => {
  it('skips a poll of a page not edited since the last clean walk started', () => {
    expect(shouldSkipPageWalk(unchangedPagePoll())).toBe(true);
  });

  it.each(['manual', 'webhook'] as const)(
    'always walks on a %s sync',
    (trigger) => {
      expect(shouldSkipPageWalk(unchangedPagePoll({ trigger }))).toBe(false);
    }
  );

  it.each([['database'], [null]] as const)(
    'always walks a subscription whose type is %s',
    (objectType) => {
      expect(shouldSkipPageWalk(unchangedPagePoll({ objectType }))).toBe(false);
    }
  );

  it('walks when Notion did not report an edit time', () => {
    expect(
      shouldSkipPageWalk(unchangedPagePoll({ pageLastEditedAt: null }))
    ).toBe(false);
  });

  it('walks when this process has no clean walk on record', () => {
    expect(shouldSkipPageWalk(unchangedPagePoll({ lastWalk: null }))).toBe(
      false
    );
  });

  it('walks when the last sync left an error', () => {
    expect(
      shouldSkipPageWalk(unchangedPagePoll({ lastError: '1 card failed: x' }))
    ).toBe(false);
  });

  it('walks when the page was edited within the safety margin before the last walk started', () => {
    const lastWalkStart = NOW - 5 * MINUTE;
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({
          pageLastEditedAt: new Date(
            lastWalkStart - PAGE_EDIT_SAFETY_MARGIN_MS + 1
          ),
        })
      )
    ).toBe(false);
  });

  it('skips once the edit is older than the last walk start minus the margin', () => {
    const lastWalkStart = NOW - 5 * MINUTE;
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({
          pageLastEditedAt: new Date(
            lastWalkStart - PAGE_EDIT_SAFETY_MARGIN_MS - 1
          ),
        })
      )
    ).toBe(true);
  });

  it('walks when the page was edited after the last walk started', () => {
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({ pageLastEditedAt: new Date(NOW - MINUTE) })
      )
    ).toBe(false);
  });

  it('still skips an unchanged page 30 minutes after the last clean walk', () => {
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({
          pageLastEditedAt: new Date(NOW - 30 * 24 * 60 * MINUTE),
          lastWalk: {
            startedAt: NOW - 30 * MINUTE,
            fingerprint: 'deck-a|template-a',
            readsOtherPages: false,
          },
        })
      )
    ).toBe(true);
  });

  it('walks once an hour even when the page is unchanged', () => {
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({
          pageLastEditedAt: new Date(NOW - 30 * 24 * 60 * MINUTE),
          lastWalk: {
            startedAt: NOW - FULL_WALK_INTERVAL_MS,
            fingerprint: 'deck-a|template-a',
            readsOtherPages: false,
          },
        })
      )
    ).toBe(false);
  });

  it('walks when the deck or template changed since the last walk', () => {
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({ fingerprint: 'deck-b|template-a' })
      )
    ).toBe(false);
  });

  it('walks when the last walk rendered content from other pages', () => {
    expect(
      shouldSkipPageWalk(
        unchangedPagePoll({
          lastWalk: {
            startedAt: NOW - 5 * MINUTE,
            fingerprint: 'deck-a|template-a',
            readsOtherPages: true,
          },
        })
      )
    ).toBe(false);
  });
});
