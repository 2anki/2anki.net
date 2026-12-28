import { vi, type Mocked } from 'vitest';
import {
  ParsedApkgForSend,
  SendUploadToRacUseCase,
} from './SendUploadToRacUseCase';
import { AnkifyClient, AnkifySyncMapping } from '../../entities/ankify';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySyncMappingsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import { IUploadRepository } from '../../data_layer/UploadRespository';
import { AnkiConnectClient } from '../../services/ankify/AnkiConnectClient';

const FIXED_DATE = new Date('2026-01-01T00:00:00Z');
const EXISTING_ANKI_NOTE_ID = 555;
const NEW_ANKI_NOTE_ID = 777;

const activeClient: AnkifyClient = {
  id: 1,
  owner: 42,
  container_id: 'c',
  container_name: null,
  anki_port: 20000,
  vnc_port: 21000,
  novnc_port: 22000,
  anki_connect_api_key: null,
  status: 'active',
  created_at: FIXED_DATE,
  last_active_at: FIXED_DATE,
};

const reconvertedUpload = {
  id: 7,
  owner: 42,
  filename: 'Geo.apkg',
  key: 'uploads/geo.apkg',
  size_mb: 1,
  object_id: 'abc',
  created_at: FIXED_DATE,
};

const mappingFromOldDeckName: AnkifySyncMapping = {
  id: 1,
  ankify_client_id: 1,
  source_id: 'guid-existing',
  source_type: 'apkg_guid',
  anki_note_id: EXISTING_ANKI_NOTE_ID,
  deck_name: 'Geo.docx.html',
  content_hash: null,
  last_synced_at: FIXED_DATE,
};

const reconvertedApkg = (): ParsedApkgForSend => ({
  collection: {
    noteTypes: new Map(),
    notes: new Map([
      [
        100,
        {
          id: 100,
          mid: 1,
          tags: '',
          fields: ['Capital of Norway', 'Oslo, since 1814'],
          guid: 'guid-existing',
        },
      ],
      [
        101,
        {
          id: 101,
          mid: 1,
          tags: '',
          fields: ['Capital of Sweden', 'Stockholm'],
          guid: 'guid-new',
        },
      ],
    ]),
    decks: new Map([[10, { id: 10, name: 'Geo' }]]),
    cards: [
      { id: 1, nid: 100, did: 10, ord: 0 },
      { id: 2, nid: 101, did: 10, ord: 0 },
    ],
  },
  mediaMap: new Map(),
  mediaEntries: new Map(),
});

const makeAnkiConnectStub = () => {
  const stub = {
    createDeck: vi.fn(async (_d: string) => 1),
    addNote: vi.fn(async (_n: unknown) => NEW_ANKI_NOTE_ID),
    updateNoteFields: vi.fn(async (_id: number, _f: unknown) => null),
    sync: vi.fn(async () => null),
    modelNames: vi.fn(async () => [] as string[]),
    createModel: vi.fn(async (_p: unknown) => ({ id: 1 })),
    storeMediaFile: vi.fn(async (_p: unknown) => 'ok'),
  };
  return stub as unknown as AnkiConnectClient & typeof stub;
};

const makeRepos = () => ({
  clients: {
    findActiveByOwner: vi.fn(async () => activeClient),
    touchLastActiveAt: vi.fn(),
  } as unknown as Mocked<AnkifyClientsRepositoryInterface>,
  mappings: {
    findBySourceId: vi.fn(async (_clientId: number, sourceId: string) =>
      sourceId === mappingFromOldDeckName.source_id
        ? mappingFromOldDeckName
        : null
    ),
    upsert: vi.fn(async (input) => ({ ...mappingFromOldDeckName, ...input })),
    deleteByAnkiNoteId: vi.fn(),
  } as unknown as Mocked<AnkifySyncMappingsRepositoryInterface>,
  uploads: {
    findByIdAndOwner: vi.fn(async () => reconvertedUpload),
  } as unknown as Mocked<IUploadRepository>,
});

describe('SendUploadToRacUseCase after a deck loses its file ending', () => {
  test('updates the note sent under Geo.docx.html in place and adds only the new note, to Geo', async () => {
    const { clients, mappings, uploads } = makeRepos();
    const ac = makeAnkiConnectStub();
    const useCase = new SendUploadToRacUseCase(
      clients,
      mappings,
      uploads,
      async () => reconvertedApkg(),
      () => ac
    );

    const result = await useCase.execute({ uploadId: 7, owner: 42 });

    expect(ac.updateNoteFields).toHaveBeenCalledTimes(1);
    expect(ac.updateNoteFields).toHaveBeenCalledWith(EXISTING_ANKI_NOTE_ID, {
      Front: 'Capital of Norway',
      Back: 'Oslo, since 1814',
    });
    expect(ac.addNote).toHaveBeenCalledTimes(1);
    expect(ac.addNote).toHaveBeenCalledWith(
      expect.objectContaining({
        deckName: 'Geo',
        fields: { Front: 'Capital of Sweden', Back: 'Stockholm' },
      })
    );
    expect(result).toMatchObject({
      deckNames: ['Geo'],
      created: 1,
      updated: 1,
      errors: [],
    });
  });
});
