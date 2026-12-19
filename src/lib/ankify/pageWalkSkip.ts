export const PAGE_EDIT_SAFETY_MARGIN_MS = 10 * 60 * 1000;

export const FULL_WALK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface PageWalkRecord {
  startedAt: number;
  fingerprint: string;
  readsOtherPages: boolean;
}

export interface PageWalkCheck {
  trigger: 'manual' | 'polling' | 'webhook';
  objectType: 'page' | 'database' | null | undefined;
  pageLastEditedAt: Date | null;
  lastError: string | null;
  fingerprint: string;
  lastWalk: PageWalkRecord | null;
  now: number;
}

const lastWalkStillCovers = (
  lastWalk: PageWalkRecord,
  check: PageWalkCheck
): boolean =>
  check.now - lastWalk.startedAt < FULL_WALK_INTERVAL_MS &&
  lastWalk.fingerprint === check.fingerprint &&
  !lastWalk.readsOtherPages;

const editedBeforeLastWalk = (
  pageLastEditedAt: Date,
  lastWalk: PageWalkRecord
): boolean =>
  pageLastEditedAt.getTime() < lastWalk.startedAt - PAGE_EDIT_SAFETY_MARGIN_MS;

export const shouldSkipPageWalk = (check: PageWalkCheck): boolean => {
  const { lastWalk, pageLastEditedAt } = check;
  if (
    check.trigger !== 'polling' ||
    check.objectType !== 'page' ||
    check.lastError != null ||
    lastWalk == null ||
    pageLastEditedAt == null
  ) {
    return false;
  }
  return (
    lastWalkStillCovers(lastWalk, check) &&
    editedBeforeLastWalk(pageLastEditedAt, lastWalk)
  );
};
