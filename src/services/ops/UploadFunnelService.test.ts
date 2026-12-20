import { vi, type Mock } from 'vitest';
import { UploadFunnelService } from './UploadFunnelService';
import type {
  IEventsRepository,
  IUploadFunnelReachRepository,
  UploadFunnelStageRow,
  UploadFunnelStageByOriginRow,
  ConversionFailedByReasonRow,
} from '../../data_layer/EventsRepository';
import type {
  FunnelReachByOriginCounts,
  FunnelReachCounts,
  FunnelStep,
} from '../../data_layer/funnelReachQuery';

type ReachByTarget = Partial<
  Record<
    'deck_downloaded' | 'account_created' | 'checkout_completed',
    FunnelReachCounts
  >
>;

type ReachByOriginByTarget = Partial<
  Record<
    'deck_downloaded' | 'account_created' | 'checkout_completed',
    FunnelReachByOriginCounts[]
  >
>;

const NO_REACH: FunnelReachCounts = { from_identities: 0, reached: 0 };

const NO_FAILURES: ConversionFailedByReasonRow = {
  paywall: 0,
  empty: 0,
  technical: 0,
};

function makeRepo(
  rows: UploadFunnelStageRow[],
  originRows: UploadFunnelStageByOriginRow[] = [],
  failedByReason: ConversionFailedByReasonRow = NO_FAILURES,
  reach: ReachByTarget = {},
  reachByOrigin: ReachByOriginByTarget = {}
): IEventsRepository & IUploadFunnelReachRepository {
  return {
    funnelReach: vi.fn(
      async (step: FunnelStep) =>
        reach[step.to as keyof ReachByTarget] ?? NO_REACH
    ),
    funnelReachByOrigin: vi.fn(
      async (step: FunnelStep) =>
        reachByOrigin[step.to as keyof ReachByOriginByTarget] ?? []
    ),
    insertEvents: vi.fn(),
    countByName: vi.fn(),
    countDistinctUsers: vi.fn(),
    countByNameForUser: vi.fn(),
    lastEventAt: vi.fn(),
    groupPaywallShownByVariantAndSurface: vi.fn(),
    groupPaywallClicksByVariant: vi.fn(),
    groupUploadFunnel: vi.fn().mockResolvedValue(rows),
    groupUploadFunnelByOrigin: vi.fn().mockResolvedValue(originRows),
    groupConversionFailedByReason: vi.fn().mockResolvedValue(failedByReason),
  };
}

describe('UploadFunnelService', () => {
  const since = new Date('2026-05-01T00:00:00Z');

  it('returns per-stage distinct-identity counts', async () => {
    const repo = makeRepo([
      { stage: 'upload_started', distinct_identities: 100 },
      { stage: 'conversion_succeeded', distinct_identities: 72 },
      { stage: 'conversion_failed', distinct_identities: 20 },
      { stage: 'deck_downloaded', distinct_identities: 60 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages).toEqual({
      upload_started: 100,
      conversion_succeeded: 72,
      conversion_failed: 20,
      deck_downloaded: 60,
      paywall_shown: 0,
      signup: 0,
      paid: 0,
    });
    expect(result.since).toBe(since.toISOString());
  });

  it('carries the account_created count through to the signup stage', async () => {
    const repo = makeRepo([
      { stage: 'deck_downloaded', distinct_identities: 60 },
      { stage: 'account_created', distinct_identities: 18 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages?.signup).toBe(18);
  });

  it('computes the download to signup rate from downloaders who also signed up', async () => {
    const repo = makeRepo(
      [
        { stage: 'deck_downloaded', distinct_identities: 80 },
        { stage: 'account_created', distinct_identities: 20 },
      ],
      [],
      NO_FAILURES,
      { account_created: { from_identities: 80, reached: 20 } }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.download_to_signup_rate_pct).toBe(25);
  });

  it('reports a zero signup rate when no decks were downloaded', async () => {
    const repo = makeRepo([
      { stage: 'account_created', distinct_identities: 5 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages?.deck_downloaded).toBe(0);
    expect(result.download_to_signup_rate_pct).toBe(0);
  });

  it('carries the paywall_shown and paid stages through to the response', async () => {
    const repo = makeRepo([
      { stage: 'upload_started', distinct_identities: 100 },
      { stage: 'deck_downloaded', distinct_identities: 60 },
      { stage: 'paywall_shown', distinct_identities: 30 },
      { stage: 'checkout_completed', distinct_identities: 12 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages?.paywall_shown).toBe(30);
    expect(result.stages?.paid).toBe(12);
  });

  it('computes the download to paid rate from downloaders who also paid', async () => {
    const repo = makeRepo(
      [
        { stage: 'deck_downloaded', distinct_identities: 80 },
        { stage: 'checkout_completed', distinct_identities: 20 },
      ],
      [],
      NO_FAILURES,
      { checkout_completed: { from_identities: 80, reached: 20 } }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.download_to_paid_rate_pct).toBe(25);
  });

  it('reports a zero paid rate when no decks were downloaded', async () => {
    const repo = makeRepo([
      { stage: 'checkout_completed', distinct_identities: 5 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages?.deck_downloaded).toBe(0);
    expect(result.download_to_paid_rate_pct).toBe(0);
  });

  it('computes the upload to download rate from uploaders who also downloaded', async () => {
    const repo = makeRepo(
      [
        { stage: 'upload_started', distinct_identities: 200 },
        { stage: 'deck_downloaded', distinct_identities: 50 },
      ],
      [],
      NO_FAILURES,
      { deck_downloaded: { from_identities: 200, reached: 50 } }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.upload_to_download_rate_pct).toBe(25);
  });

  it('keeps every rate at or below 100% when a later stage holds identities that skipped the earlier one', async () => {
    const repo = makeRepo(
      [
        { stage: 'upload_started', distinct_identities: 10 },
        { stage: 'deck_downloaded', distinct_identities: 20 },
        { stage: 'account_created', distinct_identities: 30 },
        { stage: 'checkout_completed', distinct_identities: 25 },
      ],
      [],
      NO_FAILURES,
      {
        deck_downloaded: { from_identities: 10, reached: 6 },
        account_created: { from_identities: 20, reached: 5 },
        checkout_completed: { from_identities: 20, reached: 2 },
      }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.upload_to_download_rate_pct).toBe(60);
    expect(result.download_to_signup_rate_pct).toBe(25);
    expect(result.download_to_paid_rate_pct).toBe(10);
    expect(result.reach).toEqual({
      upload_to_download: { from: 10, reached: 6 },
      download_to_signup: { from: 20, reached: 5 },
      download_to_paid: { from: 20, reached: 2 },
    });
  });

  it('asks the repository for the three funnel steps over the same window', async () => {
    const repo = makeRepo([]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    await service.getMetrics(since);

    expect(repo.funnelReach).toHaveBeenCalledWith(
      { from: 'upload_started', to: 'deck_downloaded' },
      since
    );
    expect(repo.funnelReach).toHaveBeenCalledWith(
      { from: 'deck_downloaded', to: 'account_created' },
      since
    );
    expect(repo.funnelReach).toHaveBeenCalledWith(
      { from: 'deck_downloaded', to: 'checkout_completed' },
      since
    );
  });

  it('reports a zero rate when no uploads started', async () => {
    const repo = makeRepo([
      { stage: 'deck_downloaded', distinct_identities: 10 },
    ]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages?.upload_started).toBe(0);
    expect(result.upload_to_download_rate_pct).toBe(0);
  });

  it('breaks the funnel down per signup origin, ordered by upload volume', async () => {
    const repo = makeRepo(
      [{ stage: 'upload_started', distinct_identities: 150 }],
      [
        { origin: '/nclex', stage: 'upload_started', distinct_identities: 100 },
        { origin: '/nclex', stage: 'deck_downloaded', distinct_identities: 40 },
        {
          origin: '/nclex',
          stage: 'checkout_completed',
          distinct_identities: 8,
        },
        { origin: '/mcat', stage: 'upload_started', distinct_identities: 50 },
        { origin: null, stage: 'upload_started', distinct_identities: 25 },
      ],
      NO_FAILURES,
      {},
      {
        deck_downloaded: [
          { origin: '/nclex', from_identities: 100, reached: 40 },
          { origin: '/mcat', from_identities: 50, reached: 5 },
        ],
        checkout_completed: [
          { origin: '/nclex', from_identities: 40, reached: 8 },
        ],
      }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.by_origin.map((b) => b.origin)).toEqual([
      '/nclex',
      '/mcat',
      null,
    ]);
    const nclex = result.by_origin[0];
    expect(nclex.stages.upload_started).toBe(100);
    expect(nclex.stages.deck_downloaded).toBe(40);
    expect(nclex.stages.paid).toBe(8);
    expect(nclex.upload_to_download_rate_pct).toBe(40);
    expect(nclex.download_to_paid_rate_pct).toBe(20);
    expect(nclex.reach.download_to_paid).toEqual({ from: 40, reached: 8 });
    expect(result.by_origin[1].upload_to_download_rate_pct).toBe(10);
    expect(result.by_origin[2].reach.upload_to_download).toEqual({
      from: 0,
      reached: 0,
    });
  });

  it('returns an empty per-origin breakdown when there are no events', async () => {
    const repo = makeRepo([]);
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.by_origin).toEqual([]);
  });

  it('splits conversion_failed into paywall, empty, and technical buckets', async () => {
    const repo = makeRepo(
      [{ stage: 'conversion_failed', distinct_identities: 42 }],
      [],
      { paywall: 25, empty: 12, technical: 5 }
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.conversion_failed_by_reason).toEqual({
      paywall: 25,
      empty: 12,
      technical: 5,
    });
  });

  it('reports zeroed reason buckets on a repository error', async () => {
    const repo = makeRepo([]);
    (repo.groupConversionFailedByReason as Mock).mockRejectedValueOnce(
      new Error('db down')
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.conversion_failed_by_reason).toEqual({
      paywall: 0,
      empty: 0,
      technical: 0,
    });
    expect(result.error).toBe('db down');
  });

  it('surfaces a repository error without throwing', async () => {
    const repo = makeRepo([]);
    (repo.groupUploadFunnel as Mock).mockRejectedValueOnce(
      new Error('db down')
    );
    const service = new UploadFunnelService({ eventsRepo: repo });

    const result = await service.getMetrics(since);

    expect(result.stages).toBeNull();
    expect(result.error).toBe('db down');
  });

  describe('signup reliability guard', () => {
    const exactCutoff = new Date('2026-09-09T00:00:00.000Z');
    const justBeforeCutoff = new Date('2026-09-08T23:59:59.999Z');
    const beforeFix = new Date('2026-08-20T00:00:00.000Z');
    const afterFix = new Date('2026-09-12T00:00:00.000Z');

    it('flags the signup stage reliable when the window starts after the cutoff', async () => {
      const repo = makeRepo([
        { stage: 'account_created', distinct_identities: 18 },
      ]);
      const service = new UploadFunnelService({ eventsRepo: repo });

      const result = await service.getMetrics(afterFix);

      expect(result.signup_reliable).toBe(true);
    });

    it('treats a window starting exactly on the cutoff as reliable', async () => {
      const repo = makeRepo([]);
      const service = new UploadFunnelService({ eventsRepo: repo });

      const result = await service.getMetrics(exactCutoff);

      expect(result.signup_reliable).toBe(true);
    });

    it('flags a window ending one millisecond before the cutoff as unreliable', async () => {
      const repo = makeRepo([]);
      const service = new UploadFunnelService({ eventsRepo: repo });

      const result = await service.getMetrics(justBeforeCutoff);

      expect(result.signup_reliable).toBe(false);
    });

    it('flags the signup stage unreliable when the window starts before the cutoff', async () => {
      const repo = makeRepo([
        { stage: 'account_created', distinct_identities: 18 },
      ]);
      const service = new UploadFunnelService({ eventsRepo: repo });

      const result = await service.getMetrics(beforeFix);

      expect(result.signup_reliable).toBe(false);
    });

    it('reports the signup stage as unreliable on the error path too', async () => {
      const repo = makeRepo([]);
      (repo.groupUploadFunnel as Mock).mockRejectedValueOnce(
        new Error('db down')
      );
      const service = new UploadFunnelService({ eventsRepo: repo });

      const result = await service.getMetrics(beforeFix);

      expect(result.signup_reliable).toBe(false);
      expect(result.error).toBe('db down');
    });
  });
});
