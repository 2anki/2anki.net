import { vi, type Mock } from 'vitest';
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

const baseRow: EventRow = {
  name: 'conversion_succeeded',
  user_id: 1,
  anonymous_id: null,
  props: { source: 'upload' },
};

describe('EventsSink after the database comes back', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resumes threshold flushes once an interval flush succeeds', async () => {
    const { repo, inserted } = makeFakeRepository();
    const fakeInsert = (repo.insertEvents as Mock).getMockImplementation();
    (repo.insertEvents as Mock)
      .mockRejectedValueOnce(
        Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' })
      )
      .mockImplementation(fakeInsert!);
    const sink = new EventsSink(repo, { flushThreshold: 2 });
    sink.record(baseRow);
    sink.record(baseRow);
    await sink.waitForPendingFlush();

    await sink.flush();
    expect(repo.insertEvents).toHaveBeenCalledTimes(2);

    sink.record({ ...baseRow, name: 'checkout_completed' });
    sink.record({ ...baseRow, name: 'conversion_failed' });
    await sink.waitForPendingFlush();

    expect(repo.insertEvents).toHaveBeenCalledTimes(3);
    expect(inserted[1].map((row) => row.name)).toEqual([
      'checkout_completed',
      'conversion_failed',
    ]);
  });
});
