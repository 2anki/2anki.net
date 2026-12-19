import { AnkifySyncSlots } from '../../lib/ankify/AnkifySyncSlots';
import { vi } from 'vitest';
import type { Request, Response as ExpressResponse } from 'express';
import Knex from 'knex';
import AnkifyController from '../../controllers/AnkifyController';
import KnexConfig from '../../KnexConfig';
import { AnkifyClientsRepository } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyNotionSubscriptionsRepository } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncConflictsRepository } from '../../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifySyncLogsRepository } from '../../data_layer/ankify/AnkifySyncLogsRepository';
import { AnkifySyncMappingsRepository } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import { ADVISORY_LOCK_NAMESPACES } from '../../data_layer/JobLockRepository';
import NotionRepository from '../../data_layer/NotionRespository';
import hashToken from '../../lib/misc/hashToken';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';
import { RefreshAnkifySubscriptionUseCase } from './RefreshAnkifySubscriptionUseCase';
import {
  isAnkifySyncAlreadyRunning,
  SyncNotionPageInput,
  SyncNotionPageToRacUseCase,
} from './SyncNotionPageToRacUseCase';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

const PAGE_ID = 'concurrency-test-page';
const TOGGLE_ID = 'concurrency-test-toggle';
const SAMPLE_HASH = 'hashed-pw';
const RENDEZVOUS_TIMEOUT_MS = 300;

function rendezvous(parties: number) {
  let arrived = 0;
  let release: () => void = () => undefined;
  const allArrived = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      release();
    }
    await Promise.race([
      allArrived,
      new Promise((resolve) => setTimeout(resolve, RENDEZVOUS_TIMEOUT_MS)),
    ]);
  };
}

function fakeAnkiConnect() {
  const addedNotes: unknown[] = [];
  const bothSyncsAdding = rendezvous(2);
  let nextNoteId = 1_700_000_000_000;
  const listActions = new Set([
    'modelNames',
    'getMediaFilesNames',
    'notesInfo',
    'notesModTime',
    'findNotes',
    'multi',
  ]);

  const fetchImpl = (async (_url: string, init?: { body?: unknown }) => {
    const { action, params } = JSON.parse(String(init?.body)) as {
      action: string;
      params?: { note?: unknown };
    };
    let result: unknown = listActions.has(action) ? [] : null;
    if (action === 'version') {
      result = 6;
    }
    if (action === 'apiReflect') {
      result = { scopes: ['actions'], actions: [] };
    }
    if (action === 'addNote') {
      await bothSyncsAdding();
      addedNotes.push(params?.note);
      nextNoteId += 1;
      result = nextNoteId;
    }
    return new Response(JSON.stringify({ result, error: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  return {
    addedNotes,
    factory: () => new AnkiConnectClient('http://anki.test', fetchImpl),
  };
}

function fakeNotion() {
  const bothSyncsWalking = rendezvous(2);
  return () => async (blockId: string) => {
    if (blockId === PAGE_ID) {
      await bothSyncsWalking();
      return [
        {
          id: TOGGLE_ID,
          type: 'toggle',
          has_children: true,
          last_edited_time: '2026-12-01T12:00:00.000Z',
          toggle: { rich_text: [{ plain_text: 'What is a lock?' }] },
        },
      ];
    }
    return [
      {
        type: 'paragraph',
        paragraph: { rich_text: [{ plain_text: 'One holder at a time.' }] },
      },
    ];
  };
}

function capturingResponse(owner: number) {
  const captured: { status: number; body: unknown } = {
    status: 200,
    body: undefined,
  };
  const res = {
    locals: { owner },
    status: vi.fn((code: number) => {
      captured.status = code;
      return res;
    }),
    set: vi.fn(() => res),
    json: vi.fn((payload: unknown) => {
      captured.body = payload;
      return res;
    }),
  } as unknown as ExpressResponse;
  return { res, captured };
}

function controllerWith(
  syncUseCase: SyncNotionPageToRacUseCase,
  refreshUseCase: RefreshAnkifySubscriptionUseCase
) {
  const stubs: unknown[] = Array.from({ length: 35 }, () => ({}));
  stubs[10] = syncUseCase;
  stubs[13] = refreshUseCase;
  return new AnkifyController(
    ...(stubs as ConstructorParameters<typeof AnkifyController>)
  );
}

(RUN_INTEGRATION ? describe : describe.skip)(
  'SyncNotionPageToRacUseCase under concurrency (integration)',
  () => {
    const db = Knex(KnexConfig);
    const createdUserIds: number[] = [];

    async function seedOwnerWithClient(): Promise<{
      owner: number;
      clientId: number;
    }> {
      const stamp = `${process.pid}-${Date.now()}-${createdUserIds.length}`;
      const [user] = await db('users')
        .insert({
          name: 'ankify-lock-test',
          email: `ankify-lock-test-${stamp}@example.com`,
          password: SAMPLE_HASH,
        })
        .returning('id');
      createdUserIds.push(user.id);
      await db('notion_tokens').insert({
        owner: user.id,
        token: hashToken('notion-tok'),
      });
      const client = await new AnkifyClientsRepository(db).create({
        owner: user.id,
        container_id: `ankify-lock-test-${stamp}`,
        container_name: null,
        anki_port: 20000,
        vnc_port: 21000,
        novnc_port: 22000,
        anki_connect_api_key: null,
      });
      return { owner: user.id, clientId: client.id };
    }

    function buildUseCase(
      anki: ReturnType<typeof fakeAnkiConnect>,
      processSlots: AnkifySyncSlots = new AnkifySyncSlots(4, 1)
    ) {
      return new SyncNotionPageToRacUseCase(
        new AnkifyClientsRepository(db),
        new AnkifySyncMappingsRepository(db),
        new AnkifySyncConflictsRepository(db),
        new AnkifyNotionSubscriptionsRepository(db),
        new AnkifySyncLogsRepository(db),
        new NotionRepository(db),
        anki.factory,
        fakeNotion(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        processSlots
      );
    }

    beforeAll(() => {
      vi.stubEnv('THE_HASHING_SECRET', 'concurrency-test-hashing-key');
    });

    afterEach(async () => {
      await db('notion_tokens').whereIn('owner', createdUserIds).del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.destroy();
    });

    it('two overlapping syncs of one subscription in one process add the note once and the second reports it was already running', async () => {
      const { owner, clientId } = await seedOwnerWithClient();
      const anki = fakeAnkiConnect();
      const sharedSlots = new AnkifySyncSlots(4, 1);
      const input = (
        trigger: SyncNotionPageInput['trigger']
      ): SyncNotionPageInput => ({ owner, notionPageId: PAGE_ID, trigger });

      const results = await Promise.all([
        buildUseCase(anki, sharedSlots).execute(input('polling')),
        buildUseCase(anki, sharedSlots).execute(input('manual')),
      ]);

      expect(anki.addedNotes).toHaveLength(1);
      expect(
        await db('ankify_sync_mappings').where({ ankify_client_id: clientId })
      ).toHaveLength(1);
      expect(results.filter(isAnkifySyncAlreadyRunning)).toHaveLength(1);
    });

    it('two overlapping syncs of one subscription from two processes add the note once and the second reports it was already running', async () => {
      const { owner, clientId } = await seedOwnerWithClient();
      const anki = fakeAnkiConnect();
      const input = (
        trigger: SyncNotionPageInput['trigger']
      ): SyncNotionPageInput => ({ owner, notionPageId: PAGE_ID, trigger });

      const results = await Promise.all([
        buildUseCase(anki).execute(input('polling')),
        buildUseCase(anki).execute(input('manual')),
      ]);

      expect(anki.addedNotes).toHaveLength(1);
      expect(
        await db('ankify_sync_mappings').where({ ankify_client_id: clientId })
      ).toHaveLength(1);
      expect(results.filter(isAnkifySyncAlreadyRunning)).toHaveLength(1);
    });

    describe('a manual sync while another sync of the subscription holds the lock', () => {
      const lockHolder = Knex({ ...KnexConfig, pool: { min: 1, max: 1 } });
      let held: { subscriptionId: number } | null = null;

      async function holdSyncLock(owner: number, clientId: number) {
        const subscription = await new AnkifyNotionSubscriptionsRepository(
          db
        ).upsert({
          owner,
          ankify_client_id: clientId,
          notion_page_id: PAGE_ID,
          enabled: true,
        });
        await lockHolder.raw('select pg_advisory_lock(?, ?)', [
          ADVISORY_LOCK_NAMESPACES.ankifySync,
          subscription.id,
        ]);
        held = { subscriptionId: subscription.id };
        return subscription.id;
      }

      afterEach(async () => {
        if (held != null) {
          await lockHolder.raw('select pg_advisory_unlock(?, ?)', [
            ADVISORY_LOCK_NAMESPACES.ankifySync,
            held.subscriptionId,
          ]);
          held = null;
        }
      });

      afterAll(() => lockHolder.destroy());

      it('answers the refresh route with 409 sync_in_progress and adds nothing', async () => {
        const { owner, clientId } = await seedOwnerWithClient();
        const subscriptionId = await holdSyncLock(owner, clientId);
        const anki = fakeAnkiConnect();
        const syncUseCase = buildUseCase(anki);
        const controller = controllerWith(
          syncUseCase,
          new RefreshAnkifySubscriptionUseCase(
            new AnkifyNotionSubscriptionsRepository(db),
            syncUseCase
          )
        );
        const { res, captured } = capturingResponse(owner);

        await controller.refreshSubscription(
          { params: { id: String(subscriptionId) } } as unknown as Request,
          res
        );

        expect(captured).toEqual({
          status: 409,
          body: {
            message: 'A sync is already running. Try again in a moment.',
            code: 'sync_in_progress',
          },
        });
        expect(anki.addedNotes).toEqual([]);
      });

      it('answers the subscribe route with 409 sync_in_progress and adds nothing', async () => {
        const { owner, clientId } = await seedOwnerWithClient();
        await holdSyncLock(owner, clientId);
        const anki = fakeAnkiConnect();
        const syncUseCase = buildUseCase(anki);
        const controller = controllerWith(
          syncUseCase,
          new RefreshAnkifySubscriptionUseCase(
            new AnkifyNotionSubscriptionsRepository(db),
            syncUseCase
          )
        );
        const { res, captured } = capturingResponse(owner);

        await controller.subscribeNotionPage(
          { body: { notion_page_id: PAGE_ID } } as unknown as Request,
          res
        );

        expect(captured).toEqual({
          status: 409,
          body: {
            message: 'A sync is already running. Try again in a moment.',
            code: 'sync_in_progress',
          },
        });
        expect(anki.addedNotes).toEqual([]);
      });
    });

    it('releases the lock when a sync finishes, so the next sync of the subscription runs', async () => {
      const { owner } = await seedOwnerWithClient();
      const anki = fakeAnkiConnect();
      const useCase = buildUseCase(anki);
      const input: SyncNotionPageInput = {
        owner,
        notionPageId: PAGE_ID,
        trigger: 'manual',
      };

      const first = await useCase.execute(input);
      const second = await useCase.execute(input);

      expect(isAnkifySyncAlreadyRunning(first)).toBe(false);
      expect(isAnkifySyncAlreadyRunning(second)).toBe(false);
      expect(
        await db('pg_locks').where({
          locktype: 'advisory',
          classid: ADVISORY_LOCK_NAMESPACES.ankifySync,
        })
      ).toEqual([]);
    });
  }
);
