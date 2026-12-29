import { AnkifyExportSchedule } from '../../entities/ankify';
import { AnkifyExportSchedulesRepositoryInterface } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import { ExclusiveRun } from '../../data_layer/JobLockRepository';
import { ExportReviewDataToNotionUseCase } from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
import {
  AnkifyExportScheduler,
  ExportLock,
  MAX_EXPORT_MS,
  MAX_LOCK_WAIT_MS,
  RUN_WINDOW_MS,
} from './AnkifyExportScheduler';

const OWNER = 42;
const EXPORT_TIME = new Date('2030-03-05T22:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

const after = (ms: number) => new Date(EXPORT_TIME.getTime() + ms);

const scheduleRow = (
  overrides: Partial<AnkifyExportSchedule> = {}
): AnkifyExportSchedule => ({
  id: 7,
  owner: OWNER,
  database_id: 'tracker-database',
  time_of_day: '22:00',
  timezone: 'UTC',
  date_range_days: null,
  enabled: true,
  last_run_at: after(-DAY_MS),
  created_at: after(-10 * DAY_MS),
  updated_at: after(-DAY_MS + MINUTE_MS),
  ...overrides,
});

function setUp(
  initial: AnkifyExportSchedule,
  refusals: Array<'held' | 'at_capacity'> = []
) {
  const store: { row: AnkifyExportSchedule | null } = { row: initial };
  const repo: AnkifyExportSchedulesRepositoryInterface = {
    findByOwner: async () => store.row,
    upsertByOwner: async () => initial,
    deleteByOwner: async () => {
      store.row = null;
    },
    listEnabled: async () => (store.row?.enabled ? [store.row] : []),
    markRun: async (_id, runAt) => {
      store.row = { ...store.row!, last_run_at: runAt };
    },
  };
  let held = false;
  const lock: ExportLock = {
    runExclusivelyForId: async <T>(
      _namespace: number,
      _id: number,
      fn: () => Promise<T>
    ): Promise<ExclusiveRun<T>> => {
      const reason = refusals.shift();
      if (reason != null) {
        return { acquired: false, reason };
      }
      held = true;
      try {
        return { acquired: true, value: await fn() };
      } finally {
        held = false;
      }
    },
  };
  const execute = vi.fn(
    async (_input: { deadline?: AbortSignal }): Promise<void> => undefined
  );
  const scheduler = new AnkifyExportScheduler(
    repo,
    { execute } as unknown as ExportReviewDataToNotionUseCase,
    lock
  );
  return { store, repo, execute, scheduler, lockIsHeld: () => held };
}

describe('AnkifyExportScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('exports at the export time every day', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute } = setUp(scheduleRow());

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('exports soon after boot when the last process died during the export', async () => {
    vi.setSystemTime(after(5 * MINUTE_MS));
    const { scheduler, execute, store } = setUp(scheduleRow());

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.row?.last_run_at).toEqual(EXPORT_TIME);
  });

  it.each([
    [
      'the export is already recorded',
      5 * MINUTE_MS,
      { last_run_at: EXPORT_TIME },
    ],
    [
      'the schedule was set up after the export time',
      5 * MINUTE_MS,
      { last_run_at: null, updated_at: after(MINUTE_MS) },
    ],
    ['the export time is long past', RUN_WINDOW_MS + MINUTE_MS, {}],
  ])(
    'waits for the next day after boot when %s',
    async (_label, bootDelayMs, overrides) => {
      vi.setSystemTime(after(bootDelayMs));
      const { scheduler, execute } = setUp(scheduleRow(overrides));

      await scheduler.recoverAll();
      await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
      expect(execute).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(DAY_MS);

      expect(execute).toHaveBeenCalledTimes(1);
    }
  );

  it('waits for a free lock slot instead of dropping the day', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute } = setUp(scheduleRow(), [
      'at_capacity',
      'held',
    ]);

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a lock that is never freed and exports the next day', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const refusals = Array<'held'>(2000).fill('held');
    const { scheduler, execute } = setUp(scheduleRow(), refusals);

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MAX_LOCK_WAIT_MS + 2 * MINUTE_MS);
    refusals.length = 0;
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
    expect(execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('exports the day after other owners held every lock slot past the run window', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const refusals = Array<'at_capacity'>(5000).fill('at_capacity');
    const { scheduler, execute, store } = setUp(scheduleRow(), refusals);

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MAX_LOCK_WAIT_MS + RUN_WINDOW_MS);
    expect(execute).not.toHaveBeenCalled();
    refusals.length = 0;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.row?.last_run_at).toEqual(EXPORT_TIME);
  });

  it('tells a slow export to stop at the deadline and keeps the lock until it has', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store, lockIsHeld } = setUp(scheduleRow());
    let stopExport: (reason: Error) => void = () => undefined;
    execute.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          stopExport = reject;
        })
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MAX_EXPORT_MS);
    const { deadline } = execute.mock.calls[0][0];
    expect(deadline?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(deadline?.aborted).toBe(true);
    expect(lockIsHeld()).toBe(true);
    stopExport(new Error('stopped at the deadline'));
    await vi.advanceTimersByTimeAsync(0);

    expect(lockIsHeld()).toBe(false);
    expect(store.row?.last_run_at).toEqual(after(-DAY_MS));
  });

  it('exports nothing for a schedule deleted through the other process', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store } = setUp(scheduleRow());

    await scheduler.recoverAll();
    store.row = null;
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);

    expect(execute).not.toHaveBeenCalled();
    expect(scheduler.isArmed(OWNER)).toBe(false);
  });

  it('keeps the daily export going after one fails', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store } = setUp(scheduleRow());
    execute.mockRejectedValueOnce(new Error('anki is down'));

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(store.row?.last_run_at).toEqual(after(-DAY_MS));
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.row?.last_run_at).toEqual(after(DAY_MS));
  });

  it('keeps one timer when the schedule is saved while an export waits for the lock', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store } = setUp(
      scheduleRow(),
      Array<'held'>(20).fill('held')
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS + 10_000);
    await scheduler.configure(store.row!);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('stays armed when the schedule cannot be read after a run', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, repo } = setUp(scheduleRow());
    await scheduler.recoverAll();
    vi.spyOn(repo, 'findByOwner').mockRejectedValue(
      new Error('database is gone')
    );

    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);

    expect(scheduler.isArmed(OWNER)).toBe(true);
  });
});
