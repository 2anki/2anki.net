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

const hasRun = (schedule: AnkifyExportSchedule, runAt: Date): boolean =>
  schedule.last_run_at != null && schedule.last_run_at >= runAt;

const errorForLog = (error: unknown): { name?: string; code?: unknown } => {
  const { name, code } = Object(error) as { name?: string; code?: unknown };
  return { name, code };
};

export class AnkifyExportScheduler {
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly runs = new Map<number, Promise<void>>();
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
    this.cancel(schedule.owner);
    if (schedule.enabled) {
      this.armSchedule(schedule, this.nextRunAt(schedule));
    }
  }

  cancel(owner: number): void {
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
    await Promise.all(this.runs.values());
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
    this.cancel(schedule.owner);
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
    if (!this.runs.has(schedule.owner)) {
      const run = this.runAndLogFailure(schedule, runAt);
      this.runs.set(schedule.owner, run);
      await run;
      this.runs.delete(schedule.owner);
    }
    if (!this.stopping.signal.aborted) {
      await this.rearm(schedule, runAt);
    }
  }

  private async runAndLogFailure(
    schedule: AnkifyExportSchedule,
    runAt: Date
  ): Promise<void> {
    const label = `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner}`;
    try {
      await this.runOnceAcrossProcesses(schedule, runAt);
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
    runAt: Date
  ): Promise<void> {
    const afterThisRun = new Date(
      Math.max(this.now().getTime(), runAt.getTime())
    );
    try {
      const refreshed = await this.repo.findByOwner(schedule.owner);
      if (refreshed?.enabled) {
        this.armSchedule(refreshed, this.nextRunAt(refreshed, afterThisRun));
      } else {
        this.cancel(schedule.owner);
      }
    } catch (error) {
      console.error(
        `[ankify-scheduler] could not reload schedule ${schedule.id}; keeping its last known time`,
        error
      );
      this.armSchedule(schedule, this.nextRunAt(schedule, afterThisRun));
    }
  }

  private async runOnceAcrossProcesses(
    schedule: AnkifyExportSchedule,
    runAt: Date
  ): Promise<void> {
    const giveUpAt = this.now().getTime() + MAX_LOCK_WAIT_MS;
    while (!this.stopping.signal.aborted) {
      const run = await this.lock.runExclusivelyForId(
        ADVISORY_LOCK_NAMESPACES.ankifyReviewExport,
        schedule.owner,
        () => this.exportUnlessDone(schedule.owner, runAt)
      );
      if (run.acquired) {
        return;
      }
      if (this.now().getTime() >= giveUpAt) {
        console.warn(
          `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner} gave up waiting to export (${run.reason})`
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

  private async exportUnlessDone(owner: number, runAt: Date): Promise<void> {
    const schedule = await this.repo.findByOwner(owner);
    if (!schedule?.enabled || this.stopping.signal.aborted) {
      return;
    }
    if (hasRun(schedule, runAt)) {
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
    await this.repo.markRun(schedule.id, runAt);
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
