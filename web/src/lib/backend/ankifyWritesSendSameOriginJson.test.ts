import { afterEach, describe, expect, it, vi } from 'vitest';

import { Backend } from './Backend';

type AnkifyWrite = readonly [
  string,
  string,
  string,
  (backend: Backend) => Promise<unknown>,
];

const ANKIFY_WRITES: ReadonlyArray<AnkifyWrite> = [
  [
    'provisionAnkifyClient',
    'POST',
    '/api/ankify/clients',
    (b) => b.provisionAnkifyClient(),
  ],
  [
    'respinAnkifyClient',
    'POST',
    '/api/ankify/clients/respin',
    (b) => b.respinAnkifyClient(),
  ],
  [
    'reissueAnkifySessionUrl',
    'POST',
    '/api/ankify/clients/3/reissue-session',
    (b) => b.reissueAnkifySessionUrl(3),
  ],
  [
    'configureAnkifyExportSchedule',
    'POST',
    '/api/ankify/exports/schedule',
    (b) =>
      b.configureAnkifyExportSchedule({
        databaseId: 'db',
        timeOfDay: '09:00',
        timezone: 'Europe/Oslo',
        enabled: true,
      }),
  ],
  [
    'subscribeAnkifyNotionPage',
    'POST',
    '/api/ankify/subscriptions',
    (b) => b.subscribeAnkifyNotionPage({ notionPageId: 'page' }),
  ],
  [
    'refreshAnkifySubscription',
    'POST',
    '/api/ankify/subscriptions/3/refresh',
    (b) => b.refreshAnkifySubscription(3),
  ],
  [
    'resolveAnkifyConflict',
    'POST',
    '/api/ankify/conflicts/3/resolve',
    (b) => b.resolveAnkifyConflict(3, 'keep_notion'),
  ],
  [
    'openAnkifyConflictInAnki',
    'POST',
    '/api/ankify/conflicts/3/open-in-anki',
    (b) => b.openAnkifyConflictInAnki(3),
  ],
  [
    'openAnkifyDeckInAnki',
    'POST',
    '/api/ankify/gui-deck-overview',
    (b) => b.openAnkifyDeckInAnki('Deck'),
  ],
  [
    'editAnkifyLeech',
    'PATCH',
    '/api/ankify/leeches/3',
    (b) => b.editAnkifyLeech(3, { Front: 'f' }),
  ],
  [
    'gradeAnkifyReviewCard',
    'POST',
    '/api/ankify/review-grade',
    (b) => b.gradeAnkifyReviewCard(3, 3),
  ],
  [
    'returnAnkifyLeechToReview',
    'POST',
    '/api/ankify/leeches/3/return-to-review',
    (b) => b.returnAnkifyLeechToReview(3),
  ],
  [
    'createAnkifyReviewTracker',
    'POST',
    '/api/ankify/notion/databases',
    (b) => b.createAnkifyReviewTracker({ parentPageId: 'parent' }),
  ],
  [
    'exportAnkifyReviewData',
    'POST',
    '/api/ankify/exports/review-data',
    (b) => b.exportAnkifyReviewData({ databaseId: 'db' }),
  ],
  [
    'dispatchUploadToAnkify',
    'POST',
    '/api/ankify/dispatch',
    (b) => b.dispatchUploadToAnkify(3),
  ],
];

describe('Ankify writes the server origin check guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(ANKIFY_WRITES)(
    '%s sends a same-origin JSON body',
    async (_name, method, url, call) => {
      const fetchMock = vi
        .fn()
        .mockImplementation(async () => new Response('{}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      await call(new Backend()).then(
        () => undefined,
        () => undefined
      );

      const [calledUrl, init] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe(url);
      expect(init).toMatchObject({
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      expect(typeof init.body).toBe('string');
    }
  );
});
