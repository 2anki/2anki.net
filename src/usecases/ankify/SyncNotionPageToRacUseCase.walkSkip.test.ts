import { vi, type Mocked } from 'vitest';
import {
  NotionPageMeta,
  SyncNotionPageInput,
  SyncNotionPageToRacUseCase,
} from './SyncNotionPageToRacUseCase';
import {
  AnkifyClient,
  AnkifyNotionSubscription,
  AnkifySyncMapping,
  NewAnkifySyncMapping,
  UpsertAnkifyNotionSubscription,
} from '../../entities/ankify';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySyncMappingsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import { AnkifySyncConflictsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncLogsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncLogsRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkifySyncSlots } from '../../lib/ankify/AnkifySyncSlots';
import { NotionRenderableBlock } from '../../lib/notion-render/types';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

const OWNER = 42;
const CLIENT_ID = 1;
const PAGE_ID = 'walk-skip-page';
const TOGGLE_ID = 'walk-skip-toggle';
const MINUTE = 60 * 1000;
const START = new Date('2026-12-19T12:00:00.000Z');

const activeClient = (): AnkifyClient => ({
  id: CLIENT_ID,
  owner: OWNER,
  container_id: 'c',
  container_name: null,
  anki_port: 20000,
  vnc_port: 21000,
  novnc_port: 22000,
  anki_connect_api_key: null,
  status: 'active',
  created_at: START,
  last_active_at: START,
});

function inMemorySubscriptions() {
  let row: AnkifyNotionSubscription | null = null;
  const repo = {
    upsert: vi.fn(async (input: UpsertAnkifyNotionSubscription) => {
      row = {
        id: 7,
        owner: input.owner,
        ankify_client_id: input.ankify_client_id,
        notion_page_id: input.notion_page_id,
        notion_page_title: input.notion_page_title ?? null,
        notion_page_url: input.notion_page_url ?? null,
        notion_page_icon: input.notion_page_icon ?? null,
        target_deck:
          input.target_deck === undefined
            ? (row?.target_deck ?? null)
            : input.target_deck,
        notion_object_type: row?.notion_object_type ?? null,
        enabled: true,
        last_polled_at: row?.last_polled_at ?? null,
        last_synced_at: row?.last_synced_at ?? null,
        last_error: row?.last_error ?? null,
        created_at: row?.created_at ?? new Date(),
        updated_at: new Date(),
      };
      return { ...row };
    }),
    recordPoll: vi.fn(
      async (
        _id: number,
        options: { synced?: boolean; error?: string | null }
      ) => {
        if (row == null) {
          return;
        }
        row.last_polled_at = new Date();
        if (options.synced === true) {
          row.last_synced_at = new Date();
        }
        if (options.error !== undefined) {
          row.last_error = options.error;
        }
      }
    ),
    recordObjectType: vi.fn(
      async (_id: number, objectType: 'page' | 'database') => {
        if (row != null) {
          row.notion_object_type = objectType;
        }
      }
    ),
    runSyncExclusively: vi.fn(
      async <T>(_subscriptionId: number, sync: () => Promise<T>) => ({
        acquired: true as const,
        value: await sync(),
      })
    ),
    findByOwnerAndPageId: vi.fn(async () => row),
    setEnabled: vi.fn(),
  };
  return repo as unknown as Mocked<AnkifyNotionSubscriptionsRepositoryInterface>;
}

function inMemoryMappings() {
  const rows = new Map<string, AnkifySyncMapping>();
  const repo = {
    rows,
    findBySourceId: vi.fn(
      async (_clientId: number, sourceId: string) => rows.get(sourceId) ?? null
    ),
    findBySourceIds: vi.fn(async (_clientId: number, sourceIds: string[]) =>
      sourceIds
        .map((id) => rows.get(id))
        .filter((mapping): mapping is AnkifySyncMapping => mapping != null)
    ),
    upsert: vi.fn(async (input: NewAnkifySyncMapping) => {
      const mapping: AnkifySyncMapping = {
        id: rows.size + 1,
        last_synced_at: new Date(),
        ...input,
        content_hash: input.content_hash ?? null,
      };
      rows.set(input.source_id, mapping);
      return mapping;
    }),
    updateContentHash: vi.fn(),
    listByClient: vi.fn(async () => [...rows.values()]),
    findByAnkiNoteId: vi.fn(async () => null),
    deleteByAnkiNoteId: vi.fn(),
  };
  return repo;
}

function inMemoryConflicts() {
  const pending = new Set<string>();
  const repo = {
    pending,
    hasPending: vi.fn(async (_clientId: number, sourceId: string) =>
      pending.has(sourceId)
    ),
    pendingSourceIds: vi.fn(
      async (_clientId: number, sourceIds: string[]) =>
        new Set(sourceIds.filter((id) => pending.has(id)))
    ),
    recordOrFindPending: vi.fn(),
  };
  return repo;
}

function fakeAnkiConnect() {
  const state = { failAddNote: false };
  let nextNoteId = 1_700_000_000_000;
  const respond = (result: unknown, error: string | null = null) =>
    new Response(JSON.stringify({ result, error }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  const fetchImpl = (async (_url: string, init?: { body?: unknown }) => {
    const { action } = JSON.parse(String(init?.body)) as { action: string };
    switch (action) {
      case 'version':
        return respond(6);
      case 'apiReflect':
        return respond({ scopes: ['actions'], actions: [] });
      case 'addNote':
        if (state.failAddNote) {
          return respond(null, 'cannot create note');
        }
        nextNoteId += 1;
        return respond(nextNoteId);
      case 'modelNames':
      case 'getMediaFilesNames':
      case 'notesInfo':
        return respond([]);
      default:
        return respond(null);
    }
  }) as unknown as typeof fetch;
  return {
    state,
    factory: () => new AnkiConnectClient('http://anki.test', fetchImpl),
  };
}

function fakeNotion() {
  const fetchedBlockIds: string[] = [];
  const fetcher =
    () =>
    async (blockId: string): Promise<NotionRenderableBlock[]> => {
      fetchedBlockIds.push(blockId);
      if (blockId === PAGE_ID) {
        const toggleBlock = {
          id: TOGGLE_ID,
          type: 'toggle',
          has_children: true,
          last_edited_time: '2026-12-01T12:00:00.000Z',
          toggle: { rich_text: [{ plain_text: 'Question' }] },
        };
        return [toggleBlock];
      }
      return [
        {
          type: 'paragraph',
          paragraph: { rich_text: [{ plain_text: 'Answer' }] },
        },
      ];
    };
  const pageMeta = () => async (): Promise<NotionPageMeta> => ({
    title: 'Walk skip page',
    url: null,
    icon: null,
    objectType: 'page',
    lastEditedTime: new Date(START.getTime() - 120 * MINUTE),
  });
  return { fetchedBlockIds, fetcher, pageMeta };
}

function setup() {
  const subscriptions = inMemorySubscriptions();
  const mappings = inMemoryMappings();
  const conflicts = inMemoryConflicts();
  const anki = fakeAnkiConnect();
  const notion = fakeNotion();
  const clients = {
    findActiveByOwner: vi.fn(async () => activeClient()),
    touchLastActiveAt: vi.fn(),
  } as unknown as Mocked<AnkifyClientsRepositoryInterface>;
  const logs = {
    log: vi.fn(async () => undefined),
  } as unknown as Mocked<AnkifySyncLogsRepositoryInterface>;
  const notionRepo = {
    getNotionToken: vi.fn(async () => 'notion-token'),
  } as unknown as Mocked<INotionRepository>;
  const useCase = new SyncNotionPageToRacUseCase(
    clients,
    mappings as unknown as Mocked<AnkifySyncMappingsRepositoryInterface>,
    conflicts as unknown as Mocked<AnkifySyncConflictsRepositoryInterface>,
    subscriptions,
    logs,
    notionRepo,
    anki.factory,
    notion.fetcher,
    notion.pageMeta,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    new AnkifySyncSlots(4, 1)
  );
  const poll = (extra: Partial<SyncNotionPageInput> = {}) =>
    useCase.execute({
      owner: OWNER,
      notionPageId: PAGE_ID,
      trigger: 'polling',
      ...extra,
    });
  const pageWalks = () =>
    notion.fetchedBlockIds.filter((id) => id === PAGE_ID).length;
  const minutesLater = (minutes: number) =>
    vi.setSystemTime(Date.now() + minutes * MINUTE);
  return { anki, mappings, conflicts, poll, pageWalks, minutesLater };
}

describe('SyncNotionPageToRacUseCase walk skip', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('skips the second poll of an unchanged page after a clean walk', async () => {
    const { poll, pageWalks, minutesLater } = setup();
    await poll();
    minutesLater(5);

    await poll();

    expect(pageWalks()).toBe(1);
  });

  it('walks again when the last poll left a card error', async () => {
    const { anki, poll, pageWalks, minutesLater } = setup();
    anki.state.failAddNote = true;
    await poll();
    minutesLater(5);

    await poll();

    expect(pageWalks()).toBe(2);
  });

  it('walks again when the last poll left a pending conflict', async () => {
    const { mappings, conflicts, poll, pageWalks, minutesLater } = setup();
    await mappings.upsert({
      ankify_client_id: CLIENT_ID,
      source_id: TOGGLE_ID,
      source_type: 'notion_block',
      anki_note_id: 99,
      deck_name: 'Notion Sync',
      content_hash: 'stale',
    });
    conflicts.pending.add(TOGGLE_ID);
    await poll();
    minutesLater(5);

    await poll();

    expect(pageWalks()).toBe(2);
  });

  it('walks again when the target deck changed since the last walk', async () => {
    const { poll, pageWalks, minutesLater } = setup();
    await poll({ targetDeck: 'Biology' });
    minutesLater(5);

    await poll({ targetDeck: 'Biology::Cells' });

    expect(pageWalks()).toBe(2);
  });
});
