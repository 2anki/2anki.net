import { vi } from 'vitest';
import { EventsSink } from './EventsSink';
import { IEventsRepository, EventRow } from '../../data_layer/EventsRepository';

function makeFakeRepository() {
  const inserted: EventRow[][] = [];
  const repo: IEventsRepository = {
    insertEvents: vi.fn(async (rows) => {
      inserted.push([...rows]);
    }),
    countByName: vi.fn(async () => 0),
    countDistinctUsers: vi.fn(async () => 0),
    countByNameForUser: vi.fn(async () => 0),
    lastEventAt: vi.fn(async () => null),
    groupPaywallShownByVariantAndSurface: vi.fn(async () => []),
    groupPaywallClicksByVariant: vi.fn(async () => []),
    groupUploadFunnel: vi.fn(async () => []),
    groupUploadFunnelByOrigin: vi.fn(async () => []),
    groupConversionFailedByReason: vi.fn(async () => ({
      paywall: 0,
      empty: 0,
      technical: 0,
    })),
  };
  return { repo, inserted };
}

describe('EventsSink signup_origin from a stored variant', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['//s/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/s%2F0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/s/'],
    ['/users//r/9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/users%2Fr%2F9f3a2b1c8d7e6f5a4b3c2d1e', '/users/r/'],
    ['/download/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['//download//0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10', '/download/'],
    ['/v%2F9f3a2b1c8d7e6f5a4b3c2d1e', '/v/'],
    ['/nclex', '/nclex'],
  ])(
    'stores %s as %s on a server-side event',
    async (storedOrigin, expected) => {
      const { repo, inserted } = makeFakeRepository();
      const resolver = vi.fn().mockResolvedValue(new Map([[1, storedOrigin]]));
      const sink = new EventsSink(repo, {
        flushThreshold: 1,
        signupOriginResolver: resolver,
      });

      sink.record({
        name: 'checkout_completed',
        user_id: 1,
        anonymous_id: null,
        props: { source: 'upload' },
      });
      await sink.waitForPendingFlush();

      expect(inserted[0][0].props).toEqual({
        source: 'upload',
        signup_origin: expected,
      });
    }
  );
});
