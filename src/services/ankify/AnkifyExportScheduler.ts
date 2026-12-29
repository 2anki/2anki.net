import { AnkifyExportSchedule } from '../../entities/ankify';
import { AnkifyExportSchedulesRepositoryInterface } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import {
  ADVISORY_LOCK_NAMESPACES,
  ExclusiveRun,
} from '../../data_layer/JobLockRepository';
import { ExportReviewDataToNotionUseCase } from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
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
const MAX_SLOT_WAIT_MS = 23 * 60 * 60_000;

const hasRun = (schedule: AnkifyExportSchedule, runAt: Date): boolean =>
  schedule.last_run_at != null && schedule.last_run_at >= runAt;

export class AnkifyExportScheduler {
  private readonly timers = new Map<number, NodeJS.Timeout>();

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

  shutdown(): void {
    for (const [, timer] of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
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

  private nextRunAt(schedule: AnkifyExportSchedule): Date {
    return nextDailyRunAt(schedule.time_of_day, schedule.timezone, this.now());
  }

  private armSchedule(schedule: AnkifyExportSchedule, runAt: Date): void {
    this.cancel(schedule.owner);
    const delayMs = Math.max(runAt.getTime() - this.now().getTime(), 1000);

    const timer = setTimeout(async () => {
      try {
        await this.runOnceAcrossProcesses(schedule, runAt);
      } catch (error) {
        console.error(
          `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner} failed`,
          error
        );
      } finally {
        await this.rearm(schedule);
      }
    }, delayMs);

    this.timers.set(schedule.owner, timer);
  }

  private async rearm(schedule: AnkifyExportSchedule): Promise<void> {
    try {
      const refreshed = await this.repo.findByOwner(schedule.owner);
      if (refreshed?.enabled) {
        this.armSchedule(refreshed, this.nextRunAt(refreshed));
      } else {
        this.cancel(schedule.owner);
      }
    } catch (error) {
      console.error(
        `[ankify-scheduler] could not reload schedule ${schedule.id}; keeping its last known time`,
        error
      );
      this.armSchedule(schedule, this.nextRunAt(schedule));
    }
  }

  private async runOnceAcrossProcesses(
    schedule: AnkifyExportSchedule,
    runAt: Date
  ): Promise<void> {
    const slotWaitEndsAt = runAt.getTime() + MAX_SLOT_WAIT_MS;
    let lockWaitEndsAt: number | null = null;
    for (;;) {
      const run = await this.lock.runExclusivelyForId(
        ADVISORY_LOCK_NAMESPACES.ankifyReviewExport,
        schedule.owner,
        () => this.exportUnlessDone(schedule.owner, runAt)
      );
      if (run.acquired) {
        return;
      }
      const now = this.now().getTime();
      const giveUpAt =
        run.reason === 'held'
          ? (lockWaitEndsAt ??= now + MAX_LOCK_WAIT_MS)
          : slotWaitEndsAt;
      if (now >= giveUpAt) {
        console.warn(
          `[ankify-scheduler] schedule ${schedule.id} for owner ${schedule.owner} gave up waiting to export (${run.reason})`
        );
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, this.lockRetryMs));
    }
  }

  private async exportUnlessDone(owner: number, runAt: Date): Promise<void> {
    const schedule = await this.repo.findByOwner(owner);
    if (!schedule?.enabled) {
      return;
    }
    if (hasRun(schedule, runAt)) {
      console.info(
        `[ankify-scheduler] schedule ${schedule.id} for owner ${owner} was already exported for this run`
      );
      return;
    }
    await this.exportWithDeadline(schedule);
    await this.repo.markRun(schedule.id, runAt);
  }

  private async exportWithDeadline(
    schedule: AnkifyExportSchedule
  ): Promise<void> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), MAX_EXPORT_MS);
    try {
      await this.useCase.execute({
        owner: schedule.owner,
        databaseId: schedule.database_id,
        dateRangeDays: schedule.date_range_days ?? undefined,
        deadline: deadline.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
