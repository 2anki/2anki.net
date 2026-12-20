import type {
  IEventsRepository,
  IUploadFunnelReachRepository,
  UploadFunnelStageRow,
  UploadFunnelStageByOriginRow,
  ConversionFailedByReasonRow,
} from '../../data_layer/EventsRepository';
import {
  DOWNLOAD_TO_PAID,
  DOWNLOAD_TO_SIGNUP,
  UPLOAD_TO_DOWNLOAD,
  type FunnelReachByOriginCounts,
  type FunnelReachCounts,
} from '../../data_layer/funnelReachQuery';
import type {
  UploadFunnelOriginBreakdown,
  UploadFunnelRates,
  UploadFunnelReach,
  UploadFunnelResponse,
  UploadFunnelStages,
  UploadFunnelStepReach,
} from '../../types/ops/UploadFunnel';

export type {
  ConversionFailedByReason,
  UploadFunnelOriginBreakdown,
  UploadFunnelRates,
  UploadFunnelReach,
  UploadFunnelResponse,
  UploadFunnelStages,
  UploadFunnelStepReach,
} from '../../types/ops/UploadFunnel';

export const ACCOUNT_CREATED_RELIABLE_SINCE = new Date(
  '2026-09-09T00:00:00.000Z'
);

const NO_STEP_REACH: UploadFunnelStepReach = { from: 0, reached: 0 };

const EMPTY_REACH: UploadFunnelReach = {
  upload_to_download: NO_STEP_REACH,
  download_to_signup: NO_STEP_REACH,
  download_to_paid: NO_STEP_REACH,
};

interface UploadFunnelServiceDeps {
  eventsRepo: IEventsRepository & IUploadFunnelReachRepository;
}

type ReachByOrigin = Map<string | null, UploadFunnelReach>;

export class UploadFunnelService {
  private readonly eventsRepo: IEventsRepository & IUploadFunnelReachRepository;

  constructor(deps: UploadFunnelServiceDeps) {
    this.eventsRepo = deps.eventsRepo;
  }

  async getMetrics(since: Date): Promise<UploadFunnelResponse> {
    const as_of = new Date().toISOString();
    const sinceStr = since.toISOString();
    const signup_reliable =
      since.getTime() >= ACCOUNT_CREATED_RELIABLE_SINCE.getTime();

    let rows: UploadFunnelStageRow[];
    let originRows: UploadFunnelStageByOriginRow[];
    let failedByReason: ConversionFailedByReasonRow;
    let reach: UploadFunnelReach;
    let reachByOrigin: ReachByOrigin;
    try {
      [rows, originRows, failedByReason, reach, reachByOrigin] =
        await Promise.all([
          this.eventsRepo.groupUploadFunnel(since),
          this.eventsRepo.groupUploadFunnelByOrigin(since),
          this.eventsRepo.groupConversionFailedByReason(since),
          this.readReach(since),
          this.readReachByOrigin(since),
        ]);
    } catch (err) {
      return {
        stages: null,
        by_origin: [],
        reach: EMPTY_REACH,
        conversion_failed_by_reason: { paywall: 0, empty: 0, technical: 0 },
        upload_to_download_rate_pct: 0,
        download_to_signup_rate_pct: 0,
        download_to_paid_rate_pct: 0,
        signup_reliable,
        since: sinceStr,
        as_of,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    return {
      stages: toStages(rows),
      by_origin: toOriginBreakdowns(originRows, reachByOrigin),
      reach,
      conversion_failed_by_reason: {
        paywall: failedByReason.paywall,
        empty: failedByReason.empty,
        technical: failedByReason.technical,
      },
      ...computeRates(reach),
      signup_reliable,
      since: sinceStr,
      as_of,
    };
  }

  private async readReach(since: Date): Promise<UploadFunnelReach> {
    const [uploadToDownload, downloadToSignup, downloadToPaid] =
      await Promise.all([
        this.eventsRepo.funnelReach(UPLOAD_TO_DOWNLOAD, since),
        this.eventsRepo.funnelReach(DOWNLOAD_TO_SIGNUP, since),
        this.eventsRepo.funnelReach(DOWNLOAD_TO_PAID, since),
      ]);
    return {
      upload_to_download: toStepReach(uploadToDownload),
      download_to_signup: toStepReach(downloadToSignup),
      download_to_paid: toStepReach(downloadToPaid),
    };
  }

  private async readReachByOrigin(since: Date): Promise<ReachByOrigin> {
    const [uploadToDownload, downloadToSignup, downloadToPaid] =
      await Promise.all([
        this.eventsRepo.funnelReachByOrigin(UPLOAD_TO_DOWNLOAD, since),
        this.eventsRepo.funnelReachByOrigin(DOWNLOAD_TO_SIGNUP, since),
        this.eventsRepo.funnelReachByOrigin(DOWNLOAD_TO_PAID, since),
      ]);
    const byOrigin: ReachByOrigin = new Map();
    const reachFor = (origin: string | null): UploadFunnelReach => {
      const existing = byOrigin.get(origin);
      if (existing != null) {
        return existing;
      }
      const created = { ...EMPTY_REACH };
      byOrigin.set(origin, created);
      return created;
    };
    const assign = (
      rows: FunnelReachByOriginCounts[],
      key: keyof UploadFunnelReach
    ) => {
      for (const row of rows) {
        reachFor(row.origin)[key] = toStepReach(row);
      }
    };
    assign(uploadToDownload, 'upload_to_download');
    assign(downloadToSignup, 'download_to_signup');
    assign(downloadToPaid, 'download_to_paid');
    return byOrigin;
  }
}

function toStages(rows: UploadFunnelStageRow[]): UploadFunnelStages {
  const byStage = new Map<string, number>();
  for (const row of rows) {
    byStage.set(row.stage, row.distinct_identities);
  }
  return {
    upload_started: byStage.get('upload_started') ?? 0,
    conversion_succeeded: byStage.get('conversion_succeeded') ?? 0,
    conversion_failed: byStage.get('conversion_failed') ?? 0,
    deck_downloaded: byStage.get('deck_downloaded') ?? 0,
    paywall_shown: byStage.get('paywall_shown') ?? 0,
    signup: byStage.get('account_created') ?? 0,
    paid: byStage.get('checkout_completed') ?? 0,
  };
}

function toOriginBreakdowns(
  rows: UploadFunnelStageByOriginRow[],
  reachByOrigin: ReachByOrigin
): UploadFunnelOriginBreakdown[] {
  const byOrigin = new Map<string | null, UploadFunnelStageRow[]>();
  for (const row of rows) {
    const bucket = byOrigin.get(row.origin) ?? [];
    bucket.push({
      stage: row.stage,
      distinct_identities: row.distinct_identities,
    });
    byOrigin.set(row.origin, bucket);
  }

  return [...byOrigin.entries()]
    .map(([origin, stageRows]) => {
      const reach = reachByOrigin.get(origin) ?? EMPTY_REACH;
      return {
        origin,
        stages: toStages(stageRows),
        reach,
        ...computeRates(reach),
      };
    })
    .sort((a, b) => b.stages.upload_started - a.stages.upload_started);
}

function toStepReach(counts: FunnelReachCounts): UploadFunnelStepReach {
  return { from: counts.from_identities, reached: counts.reached };
}

function ratePct(step: UploadFunnelStepReach): number {
  return step.from > 0 ? (step.reached / step.from) * 100 : 0;
}

function computeRates(reach: UploadFunnelReach): UploadFunnelRates {
  return {
    upload_to_download_rate_pct: ratePct(reach.upload_to_download),
    download_to_signup_rate_pct: ratePct(reach.download_to_signup),
    download_to_paid_rate_pct: ratePct(reach.download_to_paid),
  };
}
