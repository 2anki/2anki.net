import crypto from 'node:crypto';
import Knex from 'knex';

import KnexConfig from '../../KnexConfig';
import { AnkifyClientsRepository } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyExportSchedulesRepository } from '../../data_layer/ankify/AnkifyExportSchedulesRepository';
import {
  ADVISORY_LOCK_NAMESPACES,
  JobLockRepository,
  SessionLockSlots,
} from '../../data_layer/JobLockRepository';
import NotionRepository from '../../data_layer/NotionRespository';
import hashToken from '../../lib/misc/hashToken';
import {
  ExportReviewDataToNotionUseCase,
  NotionExportClient,
} from '../../usecases/ankify/ExportReviewDataToNotionUseCase';
import { AnkiConnectClient } from './AnkiConnectClient';
import { AnkifyExportScheduler } from './AnkifyExportScheduler';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

const EXPORT_TIME = new Date('2030-03-05T22:00:00.000Z');
const TRACKER_ID = 'tracker-database';
const SAMPLE_HASH = 'hashed-pw';
const YESTERDAY = '2030-03-04';
const TODAY = '2030-03-05';
const LOCK_RETRY_MS = 50;
const RENDEZVOUS_TIMEOUT_MS = 1000;
const TIMER_LEAD_MS = 1000;
const SETTLE_MS = 400;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function clockReachingExportTimeIn(leadMs: number): () => Date {
  const startedAt = Date.now();
  return () =>
    new Date(EXPORT_TIME.getTime() - leadMs + (Date.now() - startedAt));
}

function fakeNotion(alreadyWritten: string[] = []) {
  const writtenDays = [...alreadyWritten];
  let readers = 0;
  let release: () => void = () => undefined;
  const bothRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client: NotionExportClient = {
    getSchema: async () => ({
      properties: { Date: { type: 'date' }, Reviews: { type: 'number' } },
    }),
    databases: {
      query: async ({ filter }) => {
        const { date } = filter;
        if ('on_or_after' in date) {
          return {
            results: writtenDays
              .filter((day) => day >= date.on_or_after)
              .map((start) => ({
                properties: { Date: { date: { start, end: null } } },
              })),
          };
        }
        const results = writtenDays.filter((day) => day === date.equals);
        readers += 1;
        if (readers >= 2) {
          release();
        }
        await Promise.race([bothRead, pause(RENDEZVOUS_TIMEOUT_MS)]);
        return { results };
      },
    },
    pages: {
      create: async ({ properties }) => {
        const { date } = properties.Date as { date: { start: string } };
        writtenDays.push(date.start);
      },
    },
  };
  return { writtenDays, client };
}

function fakeAnki(days: Array<[string, number]>) {
  let historyReads = 0;
  const fetchImpl = (async (_url: string, init?: { body?: unknown }) => {
    const { action } = JSON.parse(String(init?.body)) as { action: string };
    let result: unknown = [];
    if (action === 'version') {
      result = 6;
    }
    if (action === 'getNumCardsReviewedByDay') {
      historyReads += 1;
      result = days;
    }
    return new Response(JSON.stringify({ result, error: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return {
    historyReads: () => historyReads,
    factory: () => new AnkiConnectClient('http://anki.test', fetchImpl),
  };
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'AnkifyExportScheduler in two processes on one database (integration)',
  () => {
    const oldColorDb = Knex(KnexConfig);
    const newColorDb = Knex(KnexConfig);
    const schedulers: AnkifyExportScheduler[] = [];
    let owner: number;

    function exportUseCase(
      db: typeof oldColorDb,
      notion: ReturnType<typeof fakeNotion>,
      anki: ReturnType<typeof fakeAnki>
    ) {
      return new ExportReviewDataToNotionUseCase(
        new AnkifyClientsRepository(db),
        new NotionRepository(db),
        anki.factory,
        () => notion.client
      );
    }

    async function startProcess(
      db: typeof oldColorDb,
      notion: ReturnType<typeof fakeNotion>,
      anki: ReturnType<typeof fakeAnki>,
      leadMs = TIMER_LEAD_MS
    ) {
      const schedules = new AnkifyExportSchedulesRepository(db);
      const scheduler = new AnkifyExportScheduler(
        schedules,
        exportUseCase(db, notion, anki),
        new JobLockRepository(db, new SessionLockSlots(2)),
        clockReachingExportTimeIn(leadMs),
        LOCK_RETRY_MS
      );
      schedulers.push(scheduler);
      const schedule = await schedules.findByOwner(owner);
      await scheduler.configure(schedule!);
    }

    async function lastRunAt(): Promise<Date | null> {
      const row = await newColorDb('ankify_export_schedules')
        .where({ owner })
        .first('last_run_at');
      return row.last_run_at;
    }

    async function waitForRunRecorded(): Promise<void> {
      await vi.waitFor(
        async () => expect(await lastRunAt()).toBeInstanceOf(Date),
        { timeout: 8000, interval: 50 }
      );
      await pause(SETTLE_MS);
    }

    beforeEach(async () => {
      vi.stubEnv('THE_HASHING_SECRET', 'export-scheduler-test-hashing-key');
      const stamp = crypto.randomUUID();
      const [user] = await newColorDb('users')
        .insert({
          name: 'export-scheduler-test',
          email: `export-scheduler-${stamp}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      owner = user.id;
      await newColorDb('notion_tokens').insert({
        owner,
        token: hashToken('notion-tok'),
      });
      await new AnkifyClientsRepository(newColorDb).create({
        owner,
        container_id: `export-scheduler-${stamp}`,
        container_name: null,
        anki_port: 20000,
        vnc_port: 21000,
        novnc_port: 22000,
        anki_connect_api_key: null,
      });
      await new AnkifyExportSchedulesRepository(newColorDb).upsertByOwner({
        owner,
        database_id: TRACKER_ID,
        time_of_day: '22:00',
        timezone: 'UTC',
        date_range_days: null,
        enabled: true,
      });
    });

    afterEach(async () => {
      await Promise.all(schedulers.map((scheduler) => scheduler.shutdown()));
      schedulers.length = 0;
      await newColorDb('notion_tokens').where({ owner }).del();
      await newColorDb('users').where({ id: owner }).del();
      vi.unstubAllEnvs();
    });

    afterAll(async () => {
      await oldColorDb.destroy();
      await newColorDb.destroy();
    });

    it.each([
      ['at the same moment', 0],
      ['a moment apart', 300],
    ])(
      'writes the day once when both reach the export time %s',
      async (_label, lagMs) => {
        const notion = fakeNotion();
        const anki = fakeAnki([[TODAY, 12]]);

        await startProcess(oldColorDb, notion, anki);
        await startProcess(newColorDb, notion, anki, TIMER_LEAD_MS + lagMs);
        await waitForRunRecorded();

        expect(notion.writtenDays).toEqual([TODAY]);
        expect(anki.historyReads()).toBe(1);
        expect(await lastRunAt()).toEqual(EXPORT_TIME);
      },
      15_000
    );

    it('finishes the export in the other process when the one running it dies partway', async () => {
      const notion = fakeNotion([YESTERDAY]);
      const anki = fakeAnki([
        [YESTERDAY, 9],
        [TODAY, 12],
      ]);
      const dyingProcess = Knex({ ...KnexConfig, pool: { min: 1, max: 1 } });
      await dyingProcess.raw('select pg_advisory_lock(?, ?)', [
        ADVISORY_LOCK_NAMESPACES.ankifyReviewExport,
        owner,
      ]);

      await startProcess(newColorDb, notion, anki);
      await pause(TIMER_LEAD_MS + SETTLE_MS);
      expect(anki.historyReads()).toBe(0);
      await dyingProcess.destroy();
      await waitForRunRecorded();

      expect(notion.writtenDays).toEqual([YESTERDAY, TODAY]);
    }, 15_000);

    it('hands a running export over to the other process when the first shuts down', async () => {
      const notion = fakeNotion();
      const anki = fakeAnki([
        [YESTERDAY, 9],
        [TODAY, 12],
      ]);

      await startProcess(oldColorDb, notion, anki);
      await vi.waitFor(() => expect(anki.historyReads()).toBe(1), {
        timeout: 8000,
        interval: 20,
      });
      await startProcess(newColorDb, notion, anki);
      await schedulers[0].shutdown();
      expect(await lastRunAt()).toBeNull();
      await waitForRunRecorded();

      expect([...notion.writtenDays].sort()).toEqual([YESTERDAY, TODAY]);
    }, 15_000);

    it('still runs a manual export while a scheduled one holds the lock', async () => {
      const notion = fakeNotion();
      const anki = fakeAnki([[TODAY, 12]]);
      const scheduledExport = new JobLockRepository(
        oldColorDb,
        new SessionLockSlots(1)
      );

      const run = await scheduledExport.runExclusivelyForId(
        ADVISORY_LOCK_NAMESPACES.ankifyReviewExport,
        owner,
        () =>
          exportUseCase(newColorDb, notion, anki).execute({
            owner,
            databaseId: TRACKER_ID,
          })
      );

      expect(run).toEqual({
        acquired: true,
        value: { exported: 1, skipped: 0, errors: [], totalDays: 1 },
      });
    });
  }
);
