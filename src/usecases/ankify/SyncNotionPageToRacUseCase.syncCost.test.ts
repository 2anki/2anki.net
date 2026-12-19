import { vi } from 'vitest';
import Knex from 'knex';
import KnexConfig from '../../KnexConfig';
import { AnkifyClientsRepository } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyNotionSubscriptionsRepository } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncConflictsRepository } from '../../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifySyncLogsRepository } from '../../data_layer/ankify/AnkifySyncLogsRepository';
import { AnkifySyncMappingsRepository } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import NotionRepository from '../../data_layer/NotionRespository';
import hashToken from '../../lib/misc/hashToken';
import { AnkifySyncSlots } from '../../lib/ankify/AnkifySyncSlots';
import { NotionRenderableBlock } from '../../lib/notion-render/types';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';
import { AnkifyTemplateOverrides } from '../../services/ankify/templateOverrides';
import {
  NotionPageMeta,
  SyncNotionPageInput,
  SyncNotionPageToRacUseCase,
} from './SyncNotionPageToRacUseCase';

const RUN_INTEGRATION = process.env.DATABASE_URL != null;

const PAGE_ID = 'sync-cost-test-page';
const SAMPLE_HASH = 'hashed-pw';
const HOUR = 60 * 60 * 1000;
const BLOCK_EDITED_AT = '2026-12-01T12:00:00.000Z';

interface FakeNote {
  deck: string;
  fields: Record<string, string>;
}

function fakeAnkiConnect() {
  const calls: string[] = [];
  const notes = new Map<number, FakeNote>();
  const state = { failAddNote: false };
  let nextNoteId = 1_700_000_000_000;

  const respond = (result: unknown, error: string | null = null) =>
    new Response(JSON.stringify({ result, error }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const fetchImpl = (async (_url: string, init?: { body?: unknown }) => {
    const { action, params } = JSON.parse(String(init?.body)) as {
      action: string;
      params?: {
        note?: { deckName: string; fields: Record<string, string> };
        notes?: number[];
      };
    };
    calls.push(action);
    switch (action) {
      case 'version':
        return respond(6);
      case 'apiReflect':
        return respond({
          scopes: ['actions'],
          actions: ['notesModTime', 'notesInfo'],
        });
      case 'addNote': {
        if (state.failAddNote) {
          return respond(null, 'cannot create note');
        }
        nextNoteId += 1;
        notes.set(nextNoteId, {
          deck: params?.note?.deckName ?? '',
          fields: params?.note?.fields ?? {},
        });
        return respond(nextNoteId);
      }
      case 'notesModTime':
        return respond(
          (params?.notes ?? [])
            .filter((id) => notes.has(id))
            .map((noteId) => ({ noteId, mod: 1 }))
        );
      case 'notesInfo':
        return respond(
          (params?.notes ?? []).map((noteId) => {
            const note = notes.get(noteId);
            if (note == null) {
              return {};
            }
            return {
              noteId,
              mod: 1,
              cards: [noteId],
              fields: Object.fromEntries(
                Object.entries(note.fields).map(([name, value]) => [
                  name,
                  { value, order: 0 },
                ])
              ),
            };
          })
        );
      case 'modelNames':
      case 'getMediaFilesNames':
        return respond([]);
      default:
        return respond(null);
    }
  }) as unknown as typeof fetch;

  return {
    calls,
    notes,
    state,
    factory: () => new AnkiConnectClient('http://anki.test', fetchImpl),
    countOf: (action: string) => calls.filter((a) => a === action).length,
    reset: () => {
      calls.length = 0;
    },
  };
}

interface FakeToggle {
  id: string;
  front: string;
  back: NotionRenderableBlock[];
}

const paragraph = (text: string): NotionRenderableBlock => ({
  type: 'paragraph',
  paragraph: { rich_text: [{ plain_text: text }] },
});

function fakeNotion(toggles: FakeToggle[]) {
  const page = { toggles };
  const fetchedBlockIds: string[] = [];
  const fetcher =
    () =>
    async (blockId: string): Promise<NotionRenderableBlock[]> => {
      fetchedBlockIds.push(blockId);
      if (blockId === PAGE_ID) {
        return page.toggles.map((toggle) => ({
          id: toggle.id,
          type: 'toggle',
          has_children: true,
          last_edited_time: BLOCK_EDITED_AT,
          toggle: { rich_text: [{ plain_text: toggle.front }] },
        }));
      }
      return page.toggles.find((toggle) => toggle.id === blockId)?.back ?? [];
    };
  return { page, fetchedBlockIds, fetcher };
}

function fakePageMeta() {
  const meta: { lastEditedTime: Date | null; objectType: 'page' } = {
    lastEditedTime: new Date(Date.now() - 2 * HOUR),
    objectType: 'page',
  };
  const fetcher = () => async (): Promise<NotionPageMeta> => ({
    title: 'Cost page',
    url: null,
    icon: null,
    objectType: meta.objectType,
    lastEditedTime: meta.lastEditedTime,
  });
  return { meta, fetcher };
}

const toggles = (count: number): FakeToggle[] =>
  Array.from({ length: count }, (_v, i) => ({
    id: `sync-cost-toggle-${i}`,
    front: `Question ${i}`,
    back: [paragraph(`Answer ${i}`)],
  }));

const customTemplate: AnkifyTemplateOverrides = {
  basicModelName: 'ankify-custom-basic',
  basicTemplate: {
    parent: 'n2a-basic',
    name: 'Custom',
    front: '{{Front}}',
    back: '{{Back}}',
    styling: '.card { color: red; }',
    storageKey: 'custom-basic',
  },
};

(RUN_INTEGRATION ? describe : describe.skip)(
  'SyncNotionPageToRacUseCase sync cost (integration)',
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
          name: 'ankify-cost-test',
          email: `ankify-cost-test-${stamp}@example.com`,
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
        container_id: `ankify-cost-test-${stamp}`,
        container_name: null,
        anki_port: 20000,
        vnc_port: 21000,
        novnc_port: 22000,
        anki_connect_api_key: null,
      });
      return { owner: user.id, clientId: client.id };
    }

    function buildUseCase(args: {
      anki: ReturnType<typeof fakeAnkiConnect>;
      notion: ReturnType<typeof fakeNotion>;
      pageMeta: ReturnType<typeof fakePageMeta>;
      overrides?: { current: AnkifyTemplateOverrides | null };
    }) {
      return new SyncNotionPageToRacUseCase(
        new AnkifyClientsRepository(db),
        new AnkifySyncMappingsRepository(db),
        new AnkifySyncConflictsRepository(db),
        new AnkifyNotionSubscriptionsRepository(db),
        new AnkifySyncLogsRepository(db),
        new NotionRepository(db),
        args.anki.factory,
        args.notion.fetcher,
        args.pageMeta.fetcher,
        undefined,
        undefined,
        async () => args.overrides?.current ?? null,
        undefined,
        undefined,
        new AnkifySyncSlots(4, 1)
      );
    }

    async function setup(cardCount = 1) {
      const { owner, clientId } = await seedOwnerWithClient();
      const anki = fakeAnkiConnect();
      const notion = fakeNotion(toggles(cardCount));
      const pageMeta = fakePageMeta();
      const overrides: { current: AnkifyTemplateOverrides | null } = {
        current: null,
      };
      const useCase = buildUseCase({ anki, notion, pageMeta, overrides });
      const input = (
        trigger: SyncNotionPageInput['trigger'],
        extra: Partial<SyncNotionPageInput> = {}
      ): SyncNotionPageInput => ({
        owner,
        notionPageId: PAGE_ID,
        trigger,
        ...extra,
      });
      return {
        owner,
        clientId,
        anki,
        notion,
        pageMeta,
        overrides,
        useCase,
        input,
      };
    }

    const subscriptionRow = (owner: number) =>
      db('ankify_notion_subscriptions')
        .where({ owner, notion_page_id: PAGE_ID })
        .first();

    const dispatchPayloads = async (owner: number) =>
      (
        await db('ankify_sync_logs')
          .where({ owner, kind: 'dispatch' })
          .orderBy('id', 'asc')
      ).map((row: { payload: unknown }) =>
        typeof row.payload === 'string'
          ? (JSON.parse(row.payload) as Record<string, unknown>)
          : (row.payload as Record<string, unknown>)
      );

    beforeAll(() => {
      vi.stubEnv('THE_HASHING_SECRET', 'sync-cost-test-hashing-key');
    });

    afterEach(async () => {
      vi.useRealTimers();
      await db('notion_tokens').whereIn('owner', createdUserIds).del();
      await db('users').whereIn('id', createdUserIds).del();
      createdUserIds.length = 0;
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.destroy();
    });

    describe('skipping the walk of an unchanged page', () => {
      it('skips the Notion walk and every Anki call but the ping when a polled page is unchanged', async () => {
        const { anki, notion, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;
        anki.reset();

        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toEqual([]);
        expect(anki.calls).toEqual(['version']);
      });

      it('advances the last sync time and logs the poll as a skipped walk', async () => {
        const { owner, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        const afterWalk = await subscriptionRow(owner);

        await useCase.execute(input('polling'));

        const afterSkip = await subscriptionRow(owner);
        expect(afterSkip.last_error).toBeNull();
        expect(afterSkip.last_synced_at.getTime()).toBeGreaterThanOrEqual(
          afterWalk.last_synced_at.getTime()
        );
        const payloads = await dispatchPayloads(owner);
        expect(payloads.map((p) => p.walk)).toEqual(['full', 'skipped']);
      });

      it.each(['manual', 'webhook'] as const)(
        'walks on a %s sync even when the page is unchanged',
        async (trigger) => {
          const { notion, useCase, input } = await setup();
          await useCase.execute(input('polling'));
          notion.fetchedBlockIds.length = 0;

          await useCase.execute(input(trigger));

          expect(notion.fetchedBlockIds).toContain(PAGE_ID);
        }
      );

      it('walks when the page was edited after the last walk started', async () => {
        const { notion, pageMeta, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;
        pageMeta.meta.lastEditedTime = new Date();

        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });

      it('walks again a day after the last full walk even when the page is unchanged', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { notion, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;

        vi.setSystemTime(Date.now() + 24 * HOUR + 1000);
        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });

      it('re-adds a note deleted in Anki on the daily walk', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { anki, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        anki.notes.clear();

        await useCase.execute(input('polling'));
        expect(anki.notes.size).toBe(0);

        vi.setSystemTime(Date.now() + 24 * HOUR + 1000);
        await useCase.execute(input('polling'));
        expect(anki.notes.size).toBe(1);
      });

      it('keeps walking while the last walk left a card error', async () => {
        const { anki, notion, useCase, input } = await setup();
        anki.state.failAddNote = true;
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;

        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });

      it('walks every poll when a card shows content from another page', async () => {
        const { notion, useCase, input } = await setup();
        notion.page.toggles[0].back = [
          {
            type: 'paragraph',
            paragraph: {
              rich_text: [{ type: 'mention', plain_text: 'Linked page' }],
            },
          },
        ];
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;

        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });

      it('walks when the note template changed since the last walk', async () => {
        const { notion, overrides, useCase, input } = await setup();
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;
        overrides.current = customTemplate;

        await useCase.execute(input('polling'));

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });

      it('walks on the first poll of a new process', async () => {
        const { anki, notion, pageMeta, overrides, useCase, input } =
          await setup();
        await useCase.execute(input('polling'));
        notion.fetchedBlockIds.length = 0;

        await buildUseCase({ anki, notion, pageMeta, overrides }).execute(
          input('polling')
        );

        expect(notion.fetchedBlockIds).toContain(PAGE_ID);
      });
    });

    describe('fixed Anki and database calls per sync', () => {
      it('makes no styling, action probe, media listing or deck call on a walk where nothing changed', async () => {
        const { anki, useCase, input } = await setup(3);
        await useCase.execute(input('manual'));
        await useCase.execute(input('manual'));
        anki.reset();

        await useCase.execute(input('manual'));

        expect(anki.calls).toEqual(['notesModTime']);
      });

      it('applies the styling again once a day', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { anki, useCase, input } = await setup();
        await useCase.execute(input('manual'));
        anki.reset();

        vi.setSystemTime(Date.now() + 24 * HOUR + 1000);
        await useCase.execute(input('manual'));

        expect(anki.countOf('updateModelStyling')).toBe(2);
        expect(anki.countOf('updateModelTemplates')).toBe(2);
      });

      it('applies the styling again when the note template changes', async () => {
        const { anki, overrides, useCase, input } = await setup();
        await useCase.execute(input('manual'));
        anki.reset();
        overrides.current = customTemplate;

        await useCase.execute(input('manual'));

        expect(anki.countOf('updateModelStyling')).toBe(2);
      });

      it('creates the deck of a new note before adding it', async () => {
        const { anki, notion, useCase, input } = await setup(1);
        await useCase.execute(input('manual'));
        notion.page.toggles.push(...toggles(2).slice(1));
        anki.reset();

        await useCase.execute(input('manual'));

        expect(anki.calls.indexOf('createDeck')).toBeGreaterThanOrEqual(0);
        expect(anki.calls.indexOf('createDeck')).toBeLessThan(
          anki.calls.indexOf('addNote')
        );
      });

      it('creates the deck on the first sync of a page with no cards', async () => {
        const { anki, notion, useCase, input } = await setup(0);
        expect(notion.page.toggles).toEqual([]);

        await useCase.execute(input('manual'));

        expect(anki.countOf('createDeck')).toBe(1);
      });

      it('reads the mappings and the pending conflicts of every card in one query each', async () => {
        const { notion, useCase, input } = await setup(3);
        await useCase.execute(input('manual'));
        for (const toggle of notion.page.toggles) {
          toggle.back = [paragraph(`${toggle.front} edited`)];
        }
        const selects: string[] = [];
        const onQuery = (query: { sql: string }) => {
          if (query.sql.startsWith('select')) {
            selects.push(query.sql);
          }
        };
        db.on('query', onQuery);

        await useCase.execute(input('manual'));

        db.removeListener('query', onQuery);
        expect(
          selects.filter((sql) => sql.includes('"ankify_sync_mappings"'))
        ).toHaveLength(1);
        expect(
          selects.filter((sql) => sql.includes('"ankify_sync_conflicts"'))
        ).toHaveLength(1);
      });

      it('keeps the new note of a re-added card when its deck moves in the same sync', async () => {
        const { anki, clientId, useCase, input } = await setup(1);
        await useCase.execute(input('manual'));
        anki.notes.clear();

        await useCase.execute(input('manual', { targetDeck: 'Moved' }));

        const [readdedNoteId] = [...anki.notes.keys()];
        const mapping = await db('ankify_sync_mappings')
          .where({ ankify_client_id: clientId })
          .first();
        expect(Number(mapping.anki_note_id)).toBe(readdedNoteId);
        expect(mapping.deck_name).toBe(anki.notes.get(readdedNoteId)?.deck);
      });
    });
  }
);
