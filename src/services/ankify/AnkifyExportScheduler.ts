import { AnkifyExportSchedule } from '../../entities/ankify';
import { AnkifyExportSchedulesRepositoryInterface } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import {
  ADVISORY_LOCK_NAMESPACES,
  ExclusiveRun,
} from '../../data_layer/JobLockRepository';
import {
  ExportReviewDataResult,
  ExportReviewDataToNotionUseCase,
} from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
import { nextDailyRunAt } from '../../lib/ankify/nextDailyRunAt';

export interface ExportLock {
  runExclusivelyForId<T>(
    namespace: number,
    id: number,
    fn: () => Promise<T>
  ): Promise<ExclusiveRun<T>>;
}

export const RUN_WINDOW_MS = 15 * 60_000;
export const MAX_EXPORT_MS = 30 * 60_000;
export const MAX_LOCK_WAIT_MS = 45 * 60_000;

interface OwnerRun {
  runAt: Date;
  pendingRunAt: Date | null;
  ended: Promise<void>;
}

const takePendingRunAt = (run: OwnerRun): boolean => {
  if (run.pendingRunAt == null) {
    return false;
  }
  run.runAt = run.pendingRunAt;
  run.pendingRunAt = null;
  return true;
};

const hasRun = (schedule: AnkifyExportSchedule, runAt: Date): boolean =>
  schedule.last_run_at != null && schedule.last_run_at >= runAt;

const errorForLog = (error: unknown): { name?: string; code?: unknown } => {
  const { name, code } = Object(error) as { name?: string; code?: unknown };
  return { name, code };
};

export class AnkifyExportScheduler {
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly runs = new Map<number, OwnerRun>();
  private readonly changeCounts = new Map<number, number>();
  private readonly stopping = new AbortController();

  constructor(
    private readonly repo: AnkifyExportSchedulesRepositoryInterface,
    private readonly useCase: ExportReviewDataToNotionUseCase,
    private readonly lock: ExportLock,
    private readonly now: () => Date = () => new Date(),
    private readonly lockRetryMs: number = 5_000
  ) {}

  async recoverAll(): Promise<number> {
    const schedules = await this.repo.listEnabled();
    for (const schedule of schedules) {
      this.armSchedule(
        schedule,
        this.missedRunAt(schedule) ?? this.nextRunAt(schedule)
      );
    }
    return schedules.length;
  }

  async configure(schedule: AnkifyExportSchedule): Promise<void> {
    if (schedule.enabled) {
      this.countChange(schedule.owner);
      this.armSchedule(schedule, this.nextRunAt(schedule));
    } else {
      this.cancel(schedule.owner);
    }
  }

  cancel(owner: number): void {
    this.countChange(owner);
    this.clearTimer(owner);
    const run = this.runs.get(owner);
    if (run != null) {
      run.pendingRunAt = null;
    }
  }

  private countChange(owner: number): void {
    this.changeCounts.set(owner, this.changeCount(owner) + 1);
  }

  private changeCount(owner: number): number {
    return this.changeCounts.get(owner) ?? 0;
  }

  private clearTimer(owner: number): void {
    const existing = this.timers.get(owner);
    if (existing != null) {
      clearTimeout(existing);
      this.timers.delete(owner);
    }
  }

  async shutdown(): Promise<void> {
    this.stopping.abort();
    for (const [, timer] of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    await Promise.all([...this.runs.values()].map((run) => run.ended));
  }

  isArmed(owner: number): boolean {
    return this.timers.has(owner);
  }

  private missedRunAt(schedule: AnkifyExportSchedule): Date | null {
    const now = this.now().getTime();
    const runAt = nextDailyRunAt(
      schedule.time_of_day,
      schedule.timezone,
      new Date(now - RUN_WINDOW_MS)
    );
    const isDue = runAt.getTime() <= now;
    const configuredBeforeRun = schedule.updated_at < runAt;
    return isDue && configuredBeforeRun && !hasRun(schedule, runAt)
      ? runAt
      : null;
  }

  private nextRunAt(
    schedule: AnkifyExportSchedule,
    after: Date = this.now()
  ): Date {
    return nextDailyRunAt(schedule.time_of_day, schedule.timezone, after);
  }

  private armSchedule(schedule: AnkifyExportSchedule, runAt: Date): void {
    this.clearTimer(schedule.owner);
    if (this.stopping.signal.aborted) {
      return;
    }
    const delayMs = Math.max(runAt.getTime() - this.now().getTime(), 1000);
    const timer = setTimeout(
      () => void this.runThenRearm(schedule, runAt),
      delayMs
    );
    this.timers.set(schedule.owner, timer);
  }

  private async runThenRearm(
    schedule: AnkifyExportSchedule,
    runAt: Date
  ): Promise<void> {
    const changesAtStart = this.changeCount(schedule.owner);
    const current = this.runs.get(schedule.owner);
    if (current != null) {
      this.runAfterCurrent(current, schedule, runAt);
      await this.rearm(schedule, runAt, changesAtStart);
      return;
    }
    const run: OwnerRun = {
      runAt,
      pendingRunAt: null,
      ended: Promise.resolve(),
    };
    this.runs.set(schedule.owner, run);
    run.ended = this.runUntilNonePending(schedule, run);
    await run.ended;
    this.runs.delete(schedule.owner);
    await this.rearm(schedule, run.runAt, changesAtStart);
  }

  private runAfterCurrent(
    current: OwnerRun,
    schedule: AnkifyExportSchedule,
    runAt: Date
  ): void {
    if (runAt <= current.runAt) {
      return;
    }
    current.pendingRunAt = runAt;
    console.info(
      `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner} came due during a run; exporting when that run ends`
    );
  }

  private async runUntilNonePending(
    schedule: AnkifyExportSchedule,
    run: OwnerRun
  ): Promise<void> {
    do {
      await this.runAndLogFailure(schedule, run);
    } while (takePendingRunAt(run));
  }

  private async runAndLogFailure(
    schedule: AnkifyExportSchedule,
    run: OwnerRun
  ): Promise<void> {
    const label = `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner}`;
    try {
      await this.runOnceAcrossProcesses(schedule, run);
    } catch (error) {
      if (this.stopping.signal.aborted) {
        console.info(`${label} stopped for shutdown`, errorForLog(error));
        return;
      }
      console.error(`${label} failed`, errorForLog(error));
    }
  }

  private async rearm(
    schedule: AnkifyExportSchedule,
    runAt: Date,
    changesAtStart: number
  ): Promise<void> {
    const isSuperseded = () =>
      this.stopping.signal.aborted ||
      this.changeCount(schedule.owner) !== changesAtStart;
    if (isSuperseded()) {
      return;
    }
    const afterThisRun = new Date(
      Math.max(this.now().getTime(), runAt.getTime())
    );
    try {
      const refreshed = await this.repo.findByOwner(schedule.owner);
      if (isSuperseded()) {
        return;
      }
      if (refreshed?.enabled) {
        this.armSchedule(refreshed, this.nextRunAt(refreshed, afterThisRun));
      } else {
        this.cancel(schedule.owner);
      }
    } catch (error) {
      if (isSuperseded()) {
        return;
      }
      console.error(
        `[ankify-scheduler] could not reload schedule ${schedule.id}; keeping its last known time`,
        error
      );
      this.armSchedule(schedule, this.nextRunAt(schedule, afterThisRun));
    }
  }

  private async runOnceAcrossProcesses(
    schedule: AnkifyExportSchedule,
    run: OwnerRun
  ): Promise<void> {
    const giveUpAt = run.runAt.getTime() + MAX_LOCK_WAIT_MS;
    while (!this.stopping.signal.aborted) {
      const attempt = await this.lock.runExclusivelyForId(
        ADVISORY_LOCK_NAMESPACES.ankifyReviewExport,
        schedule.owner,
        () => this.exportUnlessDone(schedule.owner, run)
      );
      if (attempt.acquired) {
        return;
      }
      if (this.now().getTime() >= giveUpAt) {
        console.warn(
          `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner} gave up waiting to export (${attempt.reason})`
        );
        return;
      }
      await this.pauseUnlessStopping(this.lockRetryMs);
    }
  }

  private pauseUnlessStopping(ms: number): Promise<void> {
    const { signal } = this.stopping;
    if (signal.aborted) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish);
    });
  }

  private async exportUnlessDone(owner: number, run: OwnerRun): Promise<void> {
    takePendingRunAt(run);
    const schedule = await this.repo.findByOwner(owner);
    if (!schedule?.enabled || this.stopping.signal.aborted) {
      return;
    }
    if (hasRun(schedule, run.runAt)) {
      console.info(
        `[ankify-scheduler] schedule ${schedule.id} for owner ${owner} was already exported for this run`
      );
      return;
    }
    const { errors, totalDays } = await this.exportWithDeadline(schedule);
    if (errors.length > 0) {
      const codes = [...new Set(errors)].join(', ');
      console.warn(
        `[ankify-scheduler] schedule ${schedule.id} for owner ${owner} is incomplete: ${errors.length} of ${totalDays} days not exported (${codes})`
      );
      return;
    }
    await this.repo.markRun(schedule.id, run.runAt);
  }

  private async exportWithDeadline(
    schedule: AnkifyExportSchedule
  ): Promise<ExportReviewDataResult> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), MAX_EXPORT_MS);
    try {
      return await this.useCase.execute({
        owner: schedule.owner,
        databaseId: schedule.database_id,
        dateRangeDays: schedule.date_range_days ?? undefined,
        deadline: AbortSignal.any([deadline.signal, this.stopping.signal]),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
