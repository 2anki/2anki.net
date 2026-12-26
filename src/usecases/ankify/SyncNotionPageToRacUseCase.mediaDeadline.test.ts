import { vi, type Mock, type Mocked } from 'vitest';
import {
  ANKIFY_MEDIA_IDLE_TIMEOUT_MS,
  ANKIFY_SYNC_MEDIA_BUDGET_MS,
  createGuardedMediaFetcher,
  isAnkifyClientOfflineSkip,
  isAnkifySyncAlreadyRunning,
  isAnkifySyncAtCapacity,
  SyncNotionPageOutcome,
  SyncNotionPageResult,
  SyncNotionPageToRacUseCase,
} from './SyncNotionPageToRacUseCase';
import {
  AnkifyClient,
  AnkifyNotionSubscription,
  AnkifySyncMapping,
  NewAnkifySyncMapping,
} from '../../entities/ankify';
import { hashCardContent } from '../../lib/ankify/hashCardContent';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySyncMappingsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import { AnkifySyncConflictsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncLogsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncLogsRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkifySyncSlots } from '../../lib/ankify/AnkifySyncSlots';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';
import { NOTION_FILE_DOWNLOAD_LIMITS } from '../../services/NotionService/helpers/mediaDownloadLimits';

vi.mock('../../services/ankify/notionPageWalker', () => ({
  walkNotionPageForFlashcards: vi.fn(),
  walkNotionDatabaseForFlashcards: vi.fn(),
}));

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    default: { isAxiosError: actual.isAxiosError, get: vi.fn() },
  };
});

vi.mock('node:dns', () => {
  const promises = { lookup: vi.fn() };
  return { default: { promises }, promises };
});

import axios from 'axios';
import dns from 'node:dns';
import { walkNotionPageForFlashcards } from '../../services/ankify/notionPageWalker';

const mockAxiosGet = axios.get as Mock;
const mockDnsLookup = dns.promises.lookup as Mock;

const OWNER = 42;
const EXTERNAL_IMAGE_URL = 'https://slow-images.example.com/stall.png';

const sampleClient = (): AnkifyClient => ({
  id: 1,
  owner: OWNER,
  container_id: 'c',
  container_name: null,
  anki_port: 20000,
  vnc_port: 21000,
  novnc_port: 22000,
  anki_connect_api_key: null,
  status: 'active',
  created_at: new Date(),
  last_active_at: new Date(),
});

const sampleSubscription = (): AnkifyNotionSubscription => ({
  id: 1,
  owner: OWNER,
  ankify_client_id: 1,
  notion_page_id: 'page-id',
  notion_page_title: null,
  notion_page_url: null,
  notion_page_icon: null,
  target_deck: null,
  enabled: true,
  last_polled_at: null,
  last_synced_at: null,
  last_error: null,
  created_at: new Date(),
  updated_at: new Date(),
});

const delegatingSourceIdLookups = <
  M extends {
    findBySourceId: (
      clientId: number,
      sourceId: string
    ) => Promise<AnkifySyncMapping | null>;
  },
>(
  mappings: M
) =>
  Object.assign(mappings, {
    findBySourceIds: vi.fn(async (clientId: number, sourceIds: string[]) => {
      const found = await Promise.all(
        sourceIds.map((id) => mappings.findBySourceId(clientId, id))
      );
      return found.filter(
        (mapping): mapping is AnkifySyncMapping => mapping != null
      );
    }),
  });

const delegatingPendingLookups = <
  C extends {
    hasPending: (clientId: number, sourceId: string) => Promise<boolean>;
  },
>(
  conflicts: C
) =>
  Object.assign(conflicts, {
    pendingSourceIds: vi.fn(async (clientId: number, sourceIds: string[]) => {
      const pending = new Set<string>();
      for (const id of sourceIds) {
        if (await conflicts.hasPending(clientId, id)) {
          pending.add(id);
        }
      }
      return pending;
    }),
  });

const makeRepos = () => ({
  clients: {
    findActiveByOwner: vi.fn(async () => sampleClient()),
    touchLastActiveAt: vi.fn(),
  } as unknown as Mocked<AnkifyClientsRepositoryInterface>,
  mappings: delegatingSourceIdLookups({
    findBySourceId: vi.fn(
      async (_clientId: number, _sourceId: string) =>
        null as AnkifySyncMapping | null
    ),
    upsert: vi.fn(),
    updateContentHash: vi.fn(),
  }) as unknown as Mocked<AnkifySyncMappingsRepositoryInterface>,
  conflicts: delegatingPendingLookups({
    hasPending: vi.fn(async (_clientId: number, _sourceId: string) => false),
    recordOrFindPending: vi.fn(),
  }) as unknown as Mocked<AnkifySyncConflictsRepositoryInterface>,
  subscriptions: {
    upsert: vi.fn(async () => sampleSubscription()),
    findByOwnerAndPageId: vi.fn(async () => sampleSubscription()),
    recordPoll: vi.fn(),
    recordObjectType: vi.fn(),
    runSyncExclusively: vi.fn(
      async <T>(_subscriptionId: number, sync: () => Promise<T>) => ({
        acquired: true as const,
        value: await sync(),
      })
    ),
  } as unknown as Mocked<AnkifyNotionSubscriptionsRepositoryInterface>,
  logs: {
    log: vi.fn(async () => undefined),
  } as unknown as Mocked<AnkifySyncLogsRepositoryInterface>,
  notionRepo: {
    getNotionToken: vi.fn(async () => 'notion-token'),
  } as unknown as Mocked<INotionRepository>,
});

const makeAnkiConnectStub = () =>
  ({
    ping: vi.fn(async () => 6),
    createDeck: vi.fn(async () => 1),
    addNote: vi.fn(async () => 7),
    notesInfo: vi.fn(async () => []),
    changeDeck: vi.fn(async () => null),
    updateNoteFields: vi.fn(async () => null),
    sync: vi.fn(async () => null),
    modelNames: vi.fn(async () => [] as string[]),
    getMediaFilesNames: vi.fn(async () => [] as string[]),
    createModel: vi.fn(async (_p: unknown) => ({ id: 1 })),
    updateModelStyling: vi.fn(async () => null),
    updateModelTemplates: vi.fn(async () => null),
    storeMediaFile: vi.fn(async () => 'stored.png'),
    apiReflect: vi.fn(async () => [] as string[]),
    notesModTime: vi.fn(async () => [] as { noteId: number; mod: number }[]),
    multi: vi.fn(async () => [] as unknown[]),
  }) as unknown as AnkiConnectClient & { [k: string]: Mock };

const expectSyncResult = (
  result: SyncNotionPageOutcome
): SyncNotionPageResult => {
  if (
    isAnkifyClientOfflineSkip(result) ||
    isAnkifySyncAlreadyRunning(result) ||
    isAnkifySyncAtCapacity(result)
  ) {
    throw new Error('expected a sync result, got a skip');
  }
  return result;
};

const buildUseCase = (
  repos: ReturnType<typeof makeRepos>,
  ac: AnkiConnectClient,
  slots: AnkifySyncSlots,
  mediaFetcher?: ReturnType<typeof createGuardedMediaFetcher>
) =>
  new SyncNotionPageToRacUseCase(
    repos.clients,
    repos.mappings,
    repos.conflicts,
    repos.subscriptions,
    repos.logs,
    repos.notionRepo,
    () => ac,
    () => async () => [],
    undefined,
    mediaFetcher,
    undefined,
    undefined,
    undefined,
    undefined,
    slots
  );

describe('SyncNotionPageToRacUseCase media fetch limits', () => {
  beforeEach(() => {
    mockAxiosGet.mockReset();
    mockDnsLookup.mockReset();
    mockDnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: '<img src="ankify-img-ext.png">',
          notion_last_edited_at: new Date(),
          media: [
            {
              block_id: 'img-ext',
              kind: 'image',
              source: 'external',
              url: EXTERNAL_IMAGE_URL,
              filename: 'ankify-img-ext.png',
            },
          ],
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const runManualSync = (useCase: SyncNotionPageToRacUseCase) =>
    useCase.execute({
      owner: OWNER,
      notionPageId: 'page-id',
      trigger: 'manual',
    });

  const withMedia = (
    media: { block_id: string; url: string; filename: string }[]
  ) =>
    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: 'Back text',
          notion_last_edited_at: new Date(),
          media: media.map((m) => ({
            ...m,
            kind: 'image',
            source: 'external',
          })),
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });

  it('gives up on a media host that never answers, finishes the sync and frees its slot', async () => {
    vi.useFakeTimers();
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const repos = makeRepos();
    const ac = makeAnkiConnectStub();
    const slots = new AnkifySyncSlots(1, 0);
    const useCase = buildUseCase(
      repos,
      ac,
      slots,
      createGuardedMediaFetcher({ maxBytes: 1024, deadlineMs: 50 })
    );

    const pending = runManualSync(useCase);
    await vi.advanceTimersByTimeAsync(50);
    const result = expectSyncResult(await pending);

    expect(ac.storeMediaFile).not.toHaveBeenCalled();
    expect(ac.addNote).toHaveBeenCalled();
    expect(result.errors).toEqual([
      'image img-ext: a remote file took longer than its 50 ms download limit',
    ]);
    expect(result.errorCodes).toEqual(['media_failed']);
    expect(slots.tryTake({ owner: OWNER, background: false }).taken).toBe(true);
  });

  it('stops fetching stalled media once the per-sync media budget is spent', async () => {
    vi.useFakeTimers();
    withMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
      {
        block_id: 'img-b',
        url: 'https://slow-images.example.com/b.png',
        filename: 'ankify-img-b.png',
      },
    ]);
    const signals: AbortSignal[] = [];
    mockAxiosGet.mockImplementation(
      (_url: string, config: { signal: AbortSignal }) => {
        signals.push(config.signal);
        return new Promise(() => undefined);
      }
    );
    const repos = makeRepos();
    const ac = makeAnkiConnectStub();
    const slots = new AnkifySyncSlots(1, 0);
    const useCase = buildUseCase(repos, ac, slots);

    const pending = runManualSync(useCase);
    await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
    const result = expectSyncResult(await pending);

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(true);
    expect(ac.storeMediaFile).not.toHaveBeenCalled();
    expect(ac.addNote).toHaveBeenCalled();
    expect(result.errors).toEqual([
      'image img-a: skipped, this sync has used its media download time',
      'image img-b: skipped, this sync has used its media download time',
    ]);
    expect(result.errorCodes).toEqual([
      'media_budget_spent',
      'media_budget_spent',
    ]);
    expect(slots.tryTake({ owner: OWNER, background: false }).taken).toBe(true);
  });

  const withMappingStore = (repos: ReturnType<typeof makeRepos>) => {
    const stored = new Map<string, AnkifySyncMapping>();
    (repos.mappings.findBySourceId as Mock).mockImplementation(
      async (_clientId: number, sourceId: string) =>
        stored.get(sourceId) ?? null
    );
    (repos.mappings.upsert as Mock).mockImplementation(
      async (input: NewAnkifySyncMapping) => {
        const mapping: AnkifySyncMapping = {
          id: 1,
          ankify_client_id: input.ankify_client_id,
          source_id: input.source_id,
          source_type: input.source_type,
          anki_note_id: input.anki_note_id,
          deck_name: input.deck_name,
          content_hash: input.content_hash ?? null,
          last_synced_at: new Date(Date.now()),
        };
        stored.set(input.source_id, mapping);
        return mapping;
      }
    );
    (repos.mappings.updateContentHash as Mock).mockImplementation(
      async (_clientId: number, sourceId: string, contentHash: string) => {
        const mapping = stored.get(sourceId);
        if (mapping != null) {
          stored.set(sourceId, { ...mapping, content_hash: contentHash });
        }
      }
    );
    return stored;
  };

  const ankiNoteWith = (back: string, mod: number) => ({
    fields: {
      Front: { value: 'Front text' },
      Back: { value: back },
    },
    mod,
  });

  const withAnkiNote = (
    ac: AnkiConnectClient,
    note: ReturnType<typeof ankiNoteWith>
  ) => {
    const stub = ac as unknown as Record<string, Mock>;
    stub.apiReflect.mockResolvedValue(['notesModTime']);
    stub.notesModTime.mockImplementation(async (ids: number[]) =>
      ids.map((noteId) => ({ noteId, mod: note.mod }))
    );
    stub.notesInfo.mockImplementation(async (ids: number[]) =>
      ids.map((noteId) => ({ noteId, ...note }))
    );
  };

  const secondsAt = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

  const withModTimeAnki = (ac: AnkiConnectClient) => {
    const stub = ac as unknown as Record<string, Mock>;
    stub.apiReflect.mockResolvedValue(['notesModTime']);
    stub.notesModTime.mockImplementation(async (ids: number[]) =>
      ids.map((noteId) => ({ noteId, mod: 0 }))
    );
    stub.notesInfo.mockImplementation(async (ids: number[]) =>
      ids.map((noteId) => ({
        noteId,
        mod: 0,
        fields: {
          Front: { value: 'Front text' },
          Back: { value: 'Back text' },
        },
      }))
    );
  };

  const withEditedEarlierMedia = (
    media: { block_id: string; url: string; filename: string }[]
  ) =>
    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: 'Back text',
          notion_last_edited_at: new Date('2026-01-01T00:00:00Z'),
          media: media.map((m) => ({
            ...m,
            kind: 'image',
            source: 'external',
          })),
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });

  it('fetches budget-skipped media again on the next sync', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    withEditedEarlierMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
      {
        block_id: 'img-b',
        url: 'https://slow-images.example.com/b.png',
        filename: 'ankify-img-b.png',
      },
    ]);
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const repos = makeRepos();
    withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));

    const first = runManualSync(useCase);
    await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
    await first;
    vi.setSystemTime(new Date('2026-06-01T01:00:00Z'));
    mockAxiosGet.mockReset();
    mockAxiosGet.mockResolvedValue({ status: 200, data: Buffer.from('PNG') });

    const second = expectSyncResult(await runManualSync(useCase));

    expect(mockAxiosGet).toHaveBeenCalledWith(
      'https://slow-images.example.com/b.png',
      expect.anything()
    );
    expect(ac.storeMediaFile).toHaveBeenCalledWith({
      filename: 'ankify-img-b.png',
      data: Buffer.from('PNG').toString('base64'),
    });
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ created: 0, unchanged: 1, errors: [] });
    expect(repos.mappings.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        anki_note_id: 7,
        content_hash: hashCardContent('Front text', 'Back text'),
      })
    );

    vi.setSystemTime(new Date('2026-06-01T02:00:00Z'));
    mockAxiosGet.mockReset();
    (ac.notesInfo as Mock).mockClear();

    const third = expectSyncResult(await runManualSync(useCase));

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(ac.notesInfo).not.toHaveBeenCalled();
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(third).toMatchObject({ created: 0, unchanged: 1, errors: [] });
  });

  it('fetches idle-timed-out media again on the next sync', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    withEditedEarlierMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
    ]);
    const idleTimeout = Object.assign(
      new Error('timeout of 30000ms exceeded'),
      {
        isAxiosError: true,
        code: 'ECONNABORTED',
      }
    );
    mockAxiosGet.mockRejectedValue(idleTimeout);
    const repos = makeRepos();
    withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));
    const realHash = hashCardContent('Front text', 'Back text');

    await runManualSync(useCase);

    expect(repos.mappings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ content_hash: `media-pending:1:${realHash}` })
    );

    vi.setSystemTime(new Date('2026-06-01T01:00:00Z'));
    mockAxiosGet.mockReset();
    mockAxiosGet.mockResolvedValue({ status: 200, data: Buffer.from('PNG') });

    const second = expectSyncResult(await runManualSync(useCase));

    expect(mockAxiosGet).toHaveBeenCalledWith(
      'https://slow-images.example.com/a.png',
      expect.anything()
    );
    expect(ac.storeMediaFile).toHaveBeenCalledWith({
      filename: 'ankify-img-a.png',
      data: Buffer.from('PNG').toString('base64'),
    });
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ created: 0, unchanged: 1, errors: [] });
  });

  it('keeps an Anki edit made while media was pending and records a conflict when Notion changes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const media = [
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
    ];
    withEditedEarlierMedia(media);
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const repos = makeRepos();
    const stored = withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));

    const first = runManualSync(useCase);
    await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
    await first;
    const firstSyncedAt = stored.get('block-1')?.last_synced_at;

    withAnkiNote(
      ac,
      ankiNoteWith('Edited in Anki', secondsAt('2026-06-01T00:30:00Z'))
    );
    vi.setSystemTime(new Date('2026-06-01T01:00:00Z'));
    mockAxiosGet.mockReset();
    mockAxiosGet.mockResolvedValue({ status: 200, data: Buffer.from('PNG') });

    await runManualSync(useCase);

    expect(stored.get('block-1')).toMatchObject({
      content_hash: hashCardContent('Front text', 'Back text'),
      last_synced_at: firstSyncedAt,
    });

    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: 'Edited in Notion',
          notion_last_edited_at: new Date('2026-06-01T01:30:00Z'),
          media: [],
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });
    vi.setSystemTime(new Date('2026-06-01T02:00:00Z'));

    const third = expectSyncResult(await runManualSync(useCase));

    expect(ac.updateNoteFields).not.toHaveBeenCalled();
    expect(repos.conflicts.recordOrFindPending).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'both_edited',
        anki_snapshot: { front: 'Front text', back: 'Edited in Anki' },
        notion_snapshot: { front: 'Front text', back: 'Edited in Notion' },
      })
    );
    expect(third).toMatchObject({ conflicts: 1, updated: 0 });
  });

  it('stops retrying pending media after N failed syncs', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    withEditedEarlierMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
    ]);
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const repos = makeRepos();
    const stored = withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));
    const realHash = hashCardContent('Front text', 'Back text');

    const syncWhileHostStalls = async (hour: number) => {
      vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, hour)));
      const pending = runManualSync(useCase);
      await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
      return expectSyncResult(await pending);
    };

    await syncWhileHostStalls(0);
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:1:${realHash}`
    );
    await syncWhileHostStalls(1);
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:2:${realHash}`
    );
    const third = await syncWhileHostStalls(2);

    expect(mockAxiosGet).toHaveBeenCalledTimes(3);
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:3:${realHash}`
    );
    expect(third.errors).toEqual([
      'image img-a: skipped, this sync has used its media download time',
      "Block block-1: media still missing after 3 syncs; it is fetched again only when the card's text changes in Notion",
    ]);
    expect(third.errorCodes).toEqual([
      'media_budget_spent',
      'media_still_missing',
    ]);

    mockAxiosGet.mockClear();
    (ac.notesInfo as Mock).mockClear();
    const fourth = await syncWhileHostStalls(3);

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(ac.notesInfo).not.toHaveBeenCalled();
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(fourth).toMatchObject({ created: 0, unchanged: 1, errors: [] });
  });

  const stallingMediaSetup = () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    withEditedEarlierMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
    ]);
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const repos = makeRepos();
    const stored = withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));
    const syncAtHour = async (hour: number) => {
      vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, hour)));
      const pending = runManualSync(useCase);
      await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
      return expectSyncResult(await pending);
    };
    return { repos, stored, ac, syncAtHour };
  };

  it('stops retrying pending media after N failed syncs when the card was edited in Anki', async () => {
    const { repos, stored, ac, syncAtHour } = stallingMediaSetup();
    const realHash = hashCardContent('Front text', 'Back text');

    await syncAtHour(0);
    withAnkiNote(
      ac,
      ankiNoteWith('Edited in Anki', secondsAt('2026-06-01T00:30:00Z'))
    );
    await syncAtHour(1);
    await syncAtHour(2);
    expect(mockAxiosGet).toHaveBeenCalledTimes(3);
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:3:${realHash}`
    );

    mockAxiosGet.mockClear();
    const later = [
      await syncAtHour(3),
      await syncAtHour(4),
      await syncAtHour(5),
    ];

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:3:${realHash}`
    );
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(ac.updateNoteFields).not.toHaveBeenCalled();
    expect(repos.mappings.updateContentHash).toHaveBeenCalled();
    for (const result of later) {
      expect(result).toMatchObject({ created: 0, unchanged: 1, errors: [] });
    }
  });

  it('stops retrying pending media after N failed syncs when Anki cannot report note mod times', async () => {
    const { stored, ac, syncAtHour } = stallingMediaSetup();
    (ac as unknown as Record<string, Mock>).apiReflect.mockResolvedValue([]);
    const realHash = hashCardContent('Front text', 'Back text');

    for (const hour of [0, 1, 2, 3, 4, 5]) {
      await syncAtHour(hour);
    }

    expect(mockAxiosGet).toHaveBeenCalledTimes(3);
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:3:${realHash}`
    );
  });

  it('fetches given-up media again once the card content changes', async () => {
    const { stored, syncAtHour } = stallingMediaSetup();
    for (const hour of [0, 1, 2]) {
      await syncAtHour(hour);
    }
    mockAxiosGet.mockReset();
    mockAxiosGet.mockResolvedValue({ status: 200, data: Buffer.from('PNG') });
    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: 'Back text changed',
          notion_last_edited_at: new Date('2026-06-01T03:30:00Z'),
          media: [
            {
              block_id: 'img-a',
              kind: 'image',
              source: 'external',
              url: 'https://slow-images.example.com/a.png',
              filename: 'ankify-img-a.png',
            },
          ],
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });

    await syncAtHour(4);

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(stored.get('block-1')?.content_hash).toBe(
      hashCardContent('Front text', 'Back text changed')
    );
  });

  it('keeps given-up media skipped when only the image changes in Notion', async () => {
    const { stored, syncAtHour } = stallingMediaSetup();
    for (const hour of [0, 1, 2]) {
      await syncAtHour(hour);
    }
    mockAxiosGet.mockReset();
    (walkNotionPageForFlashcards as Mock).mockResolvedValue({
      cards: [
        {
          notion_block_id: 'block-1',
          front: 'Front text',
          back: 'Back text',
          notion_last_edited_at: new Date('2026-06-01T03:30:00Z'),
          media: [
            {
              block_id: 'img-a',
              kind: 'image',
              source: 'external',
              url: 'https://slow-images.example.com/replaced.png',
              filename: 'ankify-img-a.png',
            },
          ],
        },
      ],
      diagnostic: {
        blocks_scanned: 1,
        blocks_matched: 1,
        pattern_hits: { toggle: 1 },
      },
    });

    await syncAtHour(4);

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:3:${hashCardContent('Front text', 'Back text')}`
    );
  });

  it('does not fetch media for a card with an open conflict', async () => {
    const { repos, stored, ac, syncAtHour } = stallingMediaSetup();
    const realHash = hashCardContent('Front text', 'Back text');
    stored.set('block-1', {
      id: 1,
      ankify_client_id: 1,
      source_id: 'block-1',
      source_type: 'notion_block',
      anki_note_id: 7,
      deck_name: 'Default',
      content_hash: `media-pending:1:${realHash}`,
      last_synced_at: new Date('2026-05-31T00:00:00Z'),
    });
    (repos.conflicts.hasPending as Mock).mockResolvedValue(true);

    const results = [
      await syncAtHour(0),
      await syncAtHour(1),
      await syncAtHour(2),
    ];

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(ac.storeMediaFile).not.toHaveBeenCalled();
    for (const result of results) {
      expect(result).toMatchObject({ conflicts: 1, errors: [] });
    }
  });

  it('counts an old-format pending hash as one failed sync', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    withEditedEarlierMedia([
      {
        block_id: 'img-a',
        url: 'https://slow-images.example.com/a.png',
        filename: 'ankify-img-a.png',
      },
    ]);
    const realHash = hashCardContent('Front text', 'Back text');
    const repos = makeRepos();
    const stored = withMappingStore(repos);
    stored.set('block-1', {
      id: 1,
      ankify_client_id: 1,
      source_id: 'block-1',
      source_type: 'notion_block',
      anki_note_id: 7,
      deck_name: 'Default',
      content_hash: `media-pending:${realHash}`,
      last_synced_at: new Date('2026-05-31T00:00:00Z'),
    });
    mockAxiosGet.mockImplementation(() => new Promise(() => undefined));
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));

    const pending = runManualSync(useCase);
    await vi.advanceTimersByTimeAsync(ANKIFY_SYNC_MEDIA_BUDGET_MS);
    await pending;

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(ac.addNote).not.toHaveBeenCalled();
    expect(stored.get('block-1')?.content_hash).toBe(
      `media-pending:2:${realHash}`
    );
  });

  it('does not fetch a 403 media file again for an unchanged card', async () => {
    withEditedEarlierMedia([
      {
        block_id: 'img-ext',
        url: EXTERNAL_IMAGE_URL,
        filename: 'ankify-img-ext.png',
      },
    ]);
    const expired = Object.assign(
      new Error('Request failed with status code 403'),
      { isAxiosError: true, response: { status: 403 } }
    );
    mockAxiosGet.mockRejectedValue(expired);
    const repos = makeRepos();
    withMappingStore(repos);
    const ac = makeAnkiConnectStub();
    withModTimeAnki(ac);
    const useCase = buildUseCase(repos, ac, new AnkifySyncSlots(1, 0));

    await runManualSync(useCase);
    const second = expectSyncResult(await runManualSync(useCase));

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ created: 0, unchanged: 1, errors: [] });
  });

  it('passes an idle timeout to the media request by default', async () => {
    mockAxiosGet.mockResolvedValue({ status: 200, data: Buffer.from('PNG') });
    const ac = makeAnkiConnectStub();

    await runManualSync(
      buildUseCase(makeRepos(), ac, new AnkifySyncSlots(1, 0))
    );

    expect(mockAxiosGet).toHaveBeenCalledWith(
      EXTERNAL_IMAGE_URL,
      expect.objectContaining({ timeout: ANKIFY_MEDIA_IDLE_TIMEOUT_MS })
    );
  });

  it('records an expired Notion file (403) as an error and still adds the note', async () => {
    const expired = Object.assign(
      new Error('Request failed with status code 403'),
      { isAxiosError: true, response: { status: 403 } }
    );
    mockAxiosGet.mockRejectedValue(expired);
    const ac = makeAnkiConnectStub();

    const result = expectSyncResult(
      await runManualSync(
        buildUseCase(makeRepos(), ac, new AnkifySyncSlots(1, 0))
      )
    );

    expect(ac.addNote).toHaveBeenCalled();
    expect(ac.storeMediaFile).not.toHaveBeenCalled();
    expect(result.errors).toEqual([
      'image img-ext: media file expired or missing (HTTP 403/404)',
    ]);
  });

  it('stores a data: URL image without a network request', async () => {
    const dataUrl = `data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}`;
    withMedia([
      { block_id: 'img-data', url: dataUrl, filename: 'ankify-img-data.png' },
    ]);
    const ac = makeAnkiConnectStub();

    const result = expectSyncResult(
      await runManualSync(
        buildUseCase(makeRepos(), ac, new AnkifySyncSlots(1, 0))
      )
    );

    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(ac.storeMediaFile).toHaveBeenCalledWith({
      filename: 'ankify-img-data.png',
      data: Buffer.from('PNGDATA').toString('base64'),
    });
    expect(result.errors).toEqual([]);
  });

  it('records an oversized media file as an error and stores nothing', async () => {
    const tooBig = Object.assign(
      new Error('maxContentLength size of 1024 exceeded'),
      { isAxiosError: true }
    );
    mockAxiosGet.mockRejectedValue(tooBig);
    const repos = makeRepos();
    const ac = makeAnkiConnectStub();
    const useCase = buildUseCase(
      repos,
      ac,
      new AnkifySyncSlots(1, 0),
      createGuardedMediaFetcher({ maxBytes: 1024, deadlineMs: 60_000 })
    );

    const result = expectSyncResult(
      await useCase.execute({
        owner: OWNER,
        notionPageId: 'page-id',
        trigger: 'manual',
      })
    );

    expect(ac.storeMediaFile).not.toHaveBeenCalled();
    expect(result.errors).toEqual([
      'image img-ext: a remote file is over its 1024 byte download limit',
    ]);
  });

  it('applies the Notion file size cap and an abort signal by default', async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: Buffer.from('PNGDATA'),
    });
    const repos = makeRepos();
    const ac = makeAnkiConnectStub();

    const result = expectSyncResult(
      await buildUseCase(repos, ac, new AnkifySyncSlots(1, 0)).execute({
        owner: OWNER,
        notionPageId: 'page-id',
        trigger: 'manual',
      })
    );

    expect(mockAxiosGet).toHaveBeenCalledWith(
      EXTERNAL_IMAGE_URL,
      expect.objectContaining({
        responseType: 'arraybuffer',
        maxContentLength: NOTION_FILE_DOWNLOAD_LIMITS.maxBytes,
        signal: expect.any(AbortSignal),
      })
    );
    expect(ac.storeMediaFile).toHaveBeenCalledWith({
      filename: 'ankify-img-ext.png',
      data: Buffer.from('PNGDATA').toString('base64'),
    });
    expect(result.errors).toEqual([]);
  });
});
