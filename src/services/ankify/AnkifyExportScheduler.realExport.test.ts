import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyExportSchedulesRepositoryInterface } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkifyExportSchedule } from '../../entities/ankify';
import {
  ExportReviewDataToNotionUseCase,
  NotionExportClient,
} from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
import { AnkiConnectClient } from './AnkiConnectClient';
import {
  AnkifyExportScheduler,
  ExportLock,
  MAX_LOCK_WAIT_MS,
} from './AnkifyExportScheduler';

const OWNER = 42;
const EXPORT_TIME = new Date('2030-03-05T22:00:00.000Z');
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOTION_REQUEST_MS = 333;
const NOTION_PAGE_SIZE = 100;

const after = (ms: number) => new Date(EXPORT_TIME.getTime() + ms);
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const daysUpTo = (last: Date, count: number): string[] =>
  Array.from({ length: count }, (_, i) =>
    isoDay(new Date(last.getTime() - (count - 1 - i) * DAY_MS))
  );

function fakeNotion(alreadyWritten: string[] = []) {
  const written = new Set(alreadyWritten);
  let requests = 0;
  const spend = async (count: number) => {
    requests += count;
    await pause(count * NOTION_REQUEST_MS);
  };
  const client: NotionExportClient = {
    getSchema: async () => {
      await spend(2);
      return {
        properties: { Date: { type: 'date' }, Reviews: { type: 'number' } },
      };
    },
    databases: {
      query: async ({ filter, start_cursor }) => {
        await spend(2);
        const { date } = filter;
        const matches = [...written].filter((day) =>
          'equals' in date ? day === date.equals : day >= date.on_or_after
        );
        const from = Number(start_cursor ?? 0);
        const to = from + NOTION_PAGE_SIZE;
        return {
          results: matches.slice(from, to).map((start) => ({
            properties: { Date: { date: { start, end: null } } },
          })),
          next_cursor: to < matches.length ? String(to) : null,
        };
      },
    },
    pages: {
      create: async ({ properties }) => {
        await spend(2);
        written.add(
          (properties.Date as { date: { start: string } }).date.start
        );
      },
    },
  };
  return { written, client, requests: () => requests };
}

function setUp({
  reviewDays,
  notion,
  refusals = [],
  hasClient = true,
}: {
  reviewDays: () => string[];
  notion: ReturnType<typeof fakeNotion>;
  refusals?: Array<'held' | 'at_capacity'>;
  hasClient?: boolean;
}) {
  const row: AnkifyExportSchedule = {
    id: 7,
    owner: OWNER,
    database_id: 'tracker-database',
    time_of_day: '22:00',
    timezone: 'UTC',
    date_range_days: null,
    enabled: true,
    last_run_at: null,
    created_at: after(-10 * DAY_MS),
    updated_at: after(-10 * DAY_MS),
  };
  const repo: AnkifyExportSchedulesRepositoryInterface = {
    findByOwner: async () => ({ ...row }),
    upsertByOwner: async () => row,
    deleteByOwner: async () => undefined,
    listEnabled: async () => [{ ...row }],
    markRun: async (_id, runAt) => {
      row.last_run_at = runAt;
    },
  };
  let held = false;
  const lock: ExportLock = {
    runExclusivelyForId: async (_namespace, _id, fn) => {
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
  const getReviewMinutesByDay = vi.fn(async () => new Map<string, number>());
  const useCase = new ExportReviewDataToNotionUseCase(
    {
      findActiveByOwner: async () =>
        hasClient
          ? { id: 1, anki_port: 20000, anki_connect_api_key: null }
          : null,
      touchLastActiveAt: async () => undefined,
    } as unknown as AnkifyClientsRepositoryInterface,
    { getNotionToken: async () => 'tok' } as unknown as INotionRepository,
    () =>
      ({
        getNumCardsReviewedByDay: async () =>
          reviewDays().map((day) => [day, 5]),
        getReviewMinutesByDay,
      }) as unknown as AnkiConnectClient,
    () => notion.client
  );
  const scheduler = new AnkifyExportScheduler(repo, useCase, lock);
  return { row, scheduler, getReviewMinutesByDay, lockIsHeld: () => held };
}

describe('AnkifyExportScheduler running the real export', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(after(-MINUTE_MS));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('works through a backlog larger than one deadline over repeated runs, then records the run', async () => {
    const history = daysUpTo(EXPORT_TIME, 3650);
    const notion = fakeNotion();
    const { row, scheduler } = setUp({ reviewDays: () => history, notion });

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
    expect(notion.written.has(history[0])).toBe(false);
    expect(notion.written.has(history[3649])).toBe(true);
    expect(row.last_run_at).toBeNull();
    await vi.advanceTimersByTimeAsync(2 * DAY_MS);

    expect(notion.written.size).toBe(3650);
    expect(notion.written.has(history[0])).toBe(true);
    expect(row.last_run_at).toEqual(after(2 * DAY_MS));
    scheduler.shutdown();
  }, 30_000);

  it('spends no request per day, and no study-time read, when every day is already written', async () => {
    const history = daysUpTo(EXPORT_TIME, 250);
    const notion = fakeNotion(history);
    const { row, scheduler, getReviewMinutesByDay } = setUp({
      reviewDays: () => history,
      notion,
    });

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

    const schemaRequests = 2;
    const threePages = 3 * 2;
    expect(notion.requests()).toBe(schemaRequests + threePages);
    expect(getReviewMinutesByDay).not.toHaveBeenCalled();
    expect(row.last_run_at).toEqual(EXPORT_TIME);
    scheduler.shutdown();
  });

  it.each(['held', 'at_capacity'] as const)(
    'gives up after the wait window when the lock is %s, and the next run writes the missed day',
    async (reason) => {
      const missedDay = isoDay(EXPORT_TIME);
      const refusals = Array<typeof reason>(2000).fill(reason);
      const notion = fakeNotion();
      const { row, scheduler } = setUp({
        reviewDays: () =>
          daysUpTo(EXPORT_TIME, 1).concat(
            isoDay(new Date()) === missedDay ? [] : [isoDay(new Date())]
          ),
        notion,
        refusals,
      });

      await scheduler.recoverAll();
      await vi.advanceTimersByTimeAsync(MAX_LOCK_WAIT_MS + 2 * MINUTE_MS);
      refusals.length = 0;
      await vi.advanceTimersByTimeAsync(20 * 60 * MINUTE_MS);
      expect([...notion.written]).toEqual([]);
      expect(row.last_run_at).toBeNull();
      expect(scheduler.isArmed(OWNER)).toBe(true);
      await vi.advanceTimersByTimeAsync(4 * 60 * MINUTE_MS);

      expect([...notion.written].sort()).toEqual([
        missedDay,
        isoDay(after(DAY_MS)),
      ]);
      expect(row.last_run_at).toEqual(after(DAY_MS));
      scheduler.shutdown();
    }
  );

  it('fails, frees the lock and waits for the next day when the owner has no active client', async () => {
    const notion = fakeNotion();
    const { row, scheduler, lockIsHeld } = setUp({
      reviewDays: () => daysUpTo(EXPORT_TIME, 2),
      notion,
      hasClient: false,
    });

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);

    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      '[ankify-scheduler] schedule 7 for owner 42 failed',
      { name: 'NoActiveAnkifyClientError', code: undefined }
    );
    expect(lockIsHeld()).toBe(false);
    expect(notion.requests()).toBe(0);
    expect(row.last_run_at).toBeNull();
    expect(scheduler.isArmed(OWNER)).toBe(true);
    scheduler.shutdown();
  });

  it('finishes the day being written on shutdown, then stops, frees the lock and records nothing', async () => {
    const history = daysUpTo(EXPORT_TIME, 100);
    const notion = fakeNotion();
    const { row, scheduler, lockIsHeld } = setUp({
      reviewDays: () => history,
      notion,
    });

    await scheduler.recoverAll();
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS - NOTION_REQUEST_MS / 2);
    expect(lockIsHeld()).toBe(true);
    const writtenBefore = notion.written.size;
    const stopped = scheduler.shutdown();
    await vi.advanceTimersByTimeAsync(4 * NOTION_REQUEST_MS);
    await stopped;

    expect(lockIsHeld()).toBe(false);
    expect(notion.written.size).toBeLessThanOrEqual(writtenBefore + 1);
    expect(notion.written.size).toBeLessThan(history.length);
    expect(row.last_run_at).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
