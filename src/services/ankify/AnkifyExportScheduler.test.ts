import { AnkifyExportSchedule } from '../../entities/ankify';
import { AnkifyExportSchedulesRepositoryInterface } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import { ExclusiveRun } from '../../data_layer/JobLockRepository';
import {
  ExportReviewDataResult,
  ExportReviewDataToNotionUseCase,
} from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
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

const COMPLETE_EXPORT: ExportReviewDataResult = {
  exported: 1,
  skipped: 2,
  errors: [],
  totalDays: 3,
};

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
  refusals: Array<'held' | 'at_capacity'> = [],
  now?: () => Date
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
  let lockAttempts = 0;
  const lock: ExportLock = {
    runExclusivelyForId: async <T>(
      _namespace: number,
      _id: number,
      fn: () => Promise<T>
    ): Promise<ExclusiveRun<T>> => {
      lockAttempts += 1;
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
    async (_input: {
      databaseId: string;
      deadline?: AbortSignal;
    }): Promise<ExportReviewDataResult> => COMPLETE_EXPORT
  );
  const scheduler = new AnkifyExportScheduler(
    repo,
    { execute } as unknown as ExportReviewDataToNotionUseCase,
    lock,
    now
  );
  return {
    store,
    repo,
    execute,
    scheduler,
    lockIsHeld: () => held,
    lockAttempts: () => lockAttempts,
  };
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

  it('tells a slow export to stop at the deadline and keeps the lock until it has', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store, lockIsHeld } = setUp(scheduleRow());
    let stopExport: (reason: Error) => void = () => undefined;
    execute.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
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

  it('records nothing for an export that missed days, and tries once more the next day', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store } = setUp(scheduleRow());
    execute.mockResolvedValueOnce({
      exported: 1,
      skipped: 4,
      errors: ['day_failed', 'day_failed', 'tracker_property_invalid'],
      totalDays: 8,
    });

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.row?.last_run_at).toEqual(after(-DAY_MS));
    expect(console.warn).toHaveBeenCalledWith(
      '[ankify-scheduler] schedule 7 for owner 42 is incomplete: 3 of 8 days not exported (day_failed, tracker_property_invalid)'
    );
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(store.row?.last_run_at).toEqual(after(DAY_MS));
  });

  it('does not repeat an incomplete export when the clock steps back over the export time', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    let clockShiftMs = 0;
    const { scheduler, execute } = setUp(
      scheduleRow(),
      [],
      () => new Date(Date.now() + clockShiftMs)
    );
    execute.mockResolvedValue({ ...COMPLETE_EXPORT, errors: ['day_failed'] });

    await scheduler.recoverAll();
    clockShiftMs = -5_000;
    await vi.advanceTimersByTimeAsync(30 * MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(scheduler.isArmed(OWNER)).toBe(true);
  });

  it('logs a failed export by error name and code, without the Notion message or body', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute } = setUp(scheduleRow());
    execute.mockRejectedValueOnce(
      Object.assign(new Error('Could not find database: Week 18'), {
        name: 'APIResponseError',
        code: 'object_not_found',
        body: '{"message":"Week 18"}',
      })
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);

    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        '[ankify-scheduler] schedule 7 for owner 42 failed',
        { name: 'APIResponseError', code: 'object_not_found' },
      ],
    ]);
  });

  it('keeps one run waiting when the owner re-saves the schedule while it waits', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const refusals = Array<'held'>(2000).fill('held');
    const { scheduler, execute, store, lockAttempts } = setUp(
      scheduleRow(),
      refusals
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS + 10_000);
    store.row = { ...store.row!, time_of_day: '22:01' };
    await scheduler.configure(store.row);
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    const attemptsBefore = lockAttempts();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(lockAttempts() - attemptsBefore).toBe(12);
    expect(scheduler.isArmed(OWNER)).toBe(true);
    refusals.length = 0;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    expect(execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  const setUpRunningExport = async (
    result: ExportReviewDataResult = COMPLETE_EXPORT
  ) => {
    vi.setSystemTime(after(-MINUTE_MS));
    const context = setUp(scheduleRow());
    let finishExport: () => void = () => undefined;
    context.execute.mockImplementationOnce(
      ({ deadline }) =>
        new Promise((resolve, reject) => {
          finishExport = () => resolve(result);
          deadline?.addEventListener('abort', () => reject(deadline.reason));
        })
    );
    const save = async (overrides: Partial<AnkifyExportSchedule>) => {
      context.store.row = scheduleRow({
        last_run_at: context.store.row?.last_run_at ?? null,
        updated_at: new Date(),
        ...overrides,
      });
      await context.scheduler.configure(context.store.row);
    };
    await context.scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS + 30_000);
    return {
      ...context,
      save,
      finishExport: async () => {
        finishExport();
        await vi.advanceTimersByTimeAsync(0);
      },
      exportedTo: () =>
        context.execute.mock.calls.map(([{ databaseId }]) => databaseId),
    };
  };

  it('exports to the new database when the owner re-saves the schedule while an export is running', async () => {
    const { store, save, finishExport, exportedTo } =
      await setUpRunningExport();

    await save({ database_id: 'new-database', time_of_day: '22:01' });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    expect(exportedTo()).toEqual(['tracker-database']);
    await finishExport();

    expect(exportedTo()).toEqual(['tracker-database', 'new-database']);
    expect(store.row?.last_run_at).toEqual(after(MINUTE_MS));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(exportedTo()).toHaveLength(3);
  });

  it('keeps the re-saved time when the running export ends before it and the schedule cannot be reloaded', async () => {
    const { repo, store, save, finishExport, exportedTo } =
      await setUpRunningExport();

    await save({ database_id: 'new-database', time_of_day: '22:01' });
    const failingReload = vi
      .spyOn(repo, 'findByOwner')
      .mockRejectedValue(new Error('connection reset'));
    await finishExport();
    failingReload.mockRestore();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(exportedTo()).toEqual(['tracker-database', 'new-database']);
    expect(store.row?.last_run_at).toEqual(after(MINUTE_MS));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(exportedTo()).toHaveLength(3);
  });

  it('keeps the re-saved time when the running export ends after it is due but before its timer fires', async () => {
    const { store, save, finishExport, exportedTo } =
      await setUpRunningExport();

    await vi.advanceTimersByTimeAsync(29_500);
    await save({ database_id: 'new-database', time_of_day: '22:01' });
    await vi.advanceTimersByTimeAsync(700);
    expect(exportedTo()).toEqual(['tracker-database']);
    await finishExport();
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(exportedTo()).toEqual(['tracker-database', 'new-database']);
    expect(store.row?.last_run_at).toEqual(after(MINUTE_MS));
    expect(vi.getTimerCount()).toBe(1);
  });

  const setUpSlowReload = async () => {
    const context = await setUpRunningExport();
    const rowBeforeReload = context.store.row;
    let settleReload: (error?: Error) => void = () => undefined;
    vi.spyOn(context.repo, 'findByOwner').mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settleReload = (error) =>
            error == null ? resolve(rowBeforeReload) : reject(error);
        })
    );
    await context.finishExport();
    return {
      ...context,
      settleReload: async (error?: Error) => {
        settleReload(error);
        await vi.advanceTimersByTimeAsync(0);
      },
    };
  };

  it.each([
    ['returns the old schedule', undefined],
    ['fails', new Error('connection reset')],
  ])(
    'keeps a time saved while the schedule is being reloaded when the reload %s',
    async (_label, reloadError) => {
      const { save, settleReload, exportedTo } = await setUpSlowReload();

      await save({ database_id: 'new-database', time_of_day: '22:01' });
      await settleReload(reloadError);
      await vi.advanceTimersByTimeAsync(MINUTE_MS);

      expect(exportedTo()).toEqual(['tracker-database', 'new-database']);
      expect(vi.getTimerCount()).toBe(1);
    }
  );

  it.each([
    ['returns the old schedule', undefined],
    ['fails', new Error('connection reset')],
  ])(
    'arms nothing for a schedule deleted while it is being reloaded when the reload %s',
    async (_label, reloadError) => {
      const { store, scheduler, settleReload } = await setUpSlowReload();

      store.row = null;
      scheduler.cancel(OWNER);
      await settleReload(reloadError);

      expect(scheduler.isArmed(OWNER)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('exports to the new database when the owner re-saves the schedule while a run waits and the other process records the old time', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const refusals = Array<'held'>(2000).fill('held');
    const { scheduler, execute, store } = setUp(scheduleRow(), refusals);

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS + 30_000);
    store.row = scheduleRow({
      database_id: 'new-database',
      time_of_day: '22:01',
    });
    await scheduler.configure(store.row);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    store.row = { ...store.row, last_run_at: EXPORT_TIME };
    refusals.length = 0;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0].databaseId).toBe('new-database');
    expect(store.row?.last_run_at).toEqual(after(MINUTE_MS));
    expect(vi.getTimerCount()).toBe(1);
  });

  it('runs only the latest of several export times that came up during one export', async () => {
    const { store, save, finishExport, exportedTo } =
      await setUpRunningExport();

    await save({ database_id: 'second-database', time_of_day: '22:01' });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await save({ database_id: 'third-database', time_of_day: '22:02' });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await finishExport();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);

    expect(exportedTo()).toEqual(['tracker-database', 'third-database']);
    expect(store.row?.last_run_at).toEqual(after(2 * MINUTE_MS));
  });

  it('runs a re-saved time once, not in a loop, when every export is incomplete', async () => {
    const incomplete: ExportReviewDataResult = {
      ...COMPLETE_EXPORT,
      errors: ['day_failed'],
    };
    const { execute, save, finishExport } =
      await setUpRunningExport(incomplete);
    execute.mockResolvedValue(incomplete);

    await save({ time_of_day: '22:01' });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await finishExport();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('stops waiting for the lock 45 minutes after a re-saved export time', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, store, lockAttempts } = setUp(
      scheduleRow(),
      Array<'held'>(2000).fill('held')
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(MINUTE_MS + 30_000);
    store.row = scheduleRow({ time_of_day: '22:01' });
    await scheduler.configure(store.row);
    await vi.advanceTimersByTimeAsync(MAX_LOCK_WAIT_MS + MINUTE_MS);
    const attemptsBefore = lockAttempts();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);

    expect(lockAttempts()).toBe(attemptsBefore);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each([
    [
      'deleted',
      async ({ scheduler, store }: ReturnType<typeof setUp>) => {
        store.row = null;
        scheduler.cancel(OWNER);
      },
    ],
    [
      'disabled',
      async ({ scheduler }: ReturnType<typeof setUp>) =>
        scheduler.configure(scheduleRow({ enabled: false })),
    ],
  ])(
    'forgets the re-saved time when the schedule is %s, even if it is set up again before the export ends',
    async (_label, remove) => {
      const context = await setUpRunningExport();
      const { execute, save, finishExport } = context;

      await save({ time_of_day: '22:01' });
      await vi.advanceTimersByTimeAsync(MINUTE_MS);
      await remove(context);
      await save({ time_of_day: '23:00' });
      await finishExport();
      await vi.advanceTimersByTimeAsync(30 * MINUTE_MS);
      expect(execute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30 * MINUTE_MS);

      expect(execute).toHaveBeenCalledTimes(2);
    }
  );

  it('forgets the re-saved time at shutdown', async () => {
    const { scheduler, execute, save, lockAttempts } =
      await setUpRunningExport();

    await save({ time_of_day: '22:01' });
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    await scheduler.shutdown();
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(lockAttempts()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never starts a run that was waiting for the lock at shutdown', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const refusals = Array<'held'>(2000).fill('held');
    const { scheduler, execute } = setUp(scheduleRow(), refusals);

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    await scheduler.shutdown();
    refusals.length = 0;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);

    expect(execute).not.toHaveBeenCalled();
  });

  it('starts no export when shutdown arrives while the schedule is being re-read', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, repo, store } = setUp(scheduleRow());
    let answerRead: () => void = () => undefined;
    vi.spyOn(repo, 'findByOwner').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerRead = () => resolve(store.row);
        })
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    const stopped = scheduler.shutdown();
    answerRead();
    await stopped;

    expect(execute).not.toHaveBeenCalled();
    expect(store.row?.last_run_at).toEqual(after(-DAY_MS));
  });

  it('aborts a running export at shutdown and resolves once its lock is free', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, execute, store, lockIsHeld } = setUp(scheduleRow());
    execute.mockImplementationOnce(
      ({ deadline }) =>
        new Promise((_resolve, reject) => {
          deadline?.addEventListener('abort', () => reject(deadline.reason));
        })
    );

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    expect(lockIsHeld()).toBe(true);
    await scheduler.shutdown();

    expect(lockIsHeld()).toBe(false);
    expect(store.row?.last_run_at).toEqual(after(-DAY_MS));
    expect(scheduler.isArmed(OWNER)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('arms nothing for a schedule saved during shutdown', async () => {
    vi.setSystemTime(after(-MINUTE_MS));
    const { scheduler, store } = setUp(scheduleRow());

    await scheduler.shutdown();
    await scheduler.configure(store.row!);

    expect(scheduler.isArmed(OWNER)).toBe(false);
  });
});
