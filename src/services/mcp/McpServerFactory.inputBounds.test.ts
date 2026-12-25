import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type express from 'express';
import type { Knex } from 'knex';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import { buildPhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import type { JobWithDownloadKey } from '../../data_layer/JobRepository';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type JobLister } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

interface UploadCall {
  body: Record<string, unknown>;
  filename: string;
}

const OWNER = '7';
const JOB_ID = '3f1c9a52-8d47-4e0b-9a61-2c5e7b9d0f13';

function pendingJob(): JobWithDownloadKey {
  return {
    object_id: JOB_ID,
    owner: OWNER,
    title: 'Cardio',
    status: 'started',
    type: 'mcp',
    download_key: null,
  } as unknown as JobWithDownloadKey;
}

async function connect() {
  const uploads: UploadCall[] = [];
  const lookups: string[] = [];
  const jobLister: JobLister = {
    getJobsByOwner: async (owner) => {
      lookups.push(owner);
      return [pendingJob()];
    },
  };
  const toolsService = new McpToolsService(
    jobLister,
    {} as DownloadService,
    {} as ApkgPreviewService,
    (req: express.Request, res: express.Response) => {
      const files = req.files as unknown as { originalname: string }[];
      uploads.push({
        body: req.body as Record<string, unknown>,
        filename: files[0].originalname,
      });
      res.status(202).json({ jobId: 'job-1' });
    },
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    buildPhotoToFlashcardsUseCase({} as Knex),
    {} as UsersRepository,
    {
      holdForPlan: async () => null,
      hasWaitingHold: async () => false,
      holdPartForPlan: async () => null,
    },
    'https://mcp.test'
  );
  const server = buildMcpServer({
    owner: OWNER,
    locals: {},
    toolsService,
    recordToolCall: () => {},
    recordToolResult: () => {},
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as CallResult;
  return { call, uploads, lookups };
}

const longName = (length: number) => 'a'.repeat(length);
const nestedName = (levels: number) =>
  Array.from({ length: levels }, (_, index) => `L${index}`).join('::');
const manyTags = (count: number) =>
  Array.from({ length: count }, (_, index) => `tag${index}`);

const cards = [{ front: 'What powers the cell?', back: 'ATP' }];

describe('MCP tool inputs are bounded before any work starts', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['a deck name over 512 characters', { deckName: longName(513) }],
    ['a deck name nested over 20 levels', { deckName: nestedName(21) }],
    [
      'a card subdeck over 512 characters',
      { cards: [{ ...cards[0], deck: longName(513) }] },
    ],
    [
      'a card subdeck nested over 20 levels',
      { cards: [{ ...cards[0], deck: nestedName(21) }] },
    ],
    ['more than 100 tags', { options: { tags: manyTags(101) } }],
    ['a tag over 100 characters', { options: { tags: [longName(101)] } }],
  ])('refuses create_deck with %s', async (_label, overrides) => {
    const { call, uploads } = await connect();

    const result = await call('create_deck', { cards, ...overrides });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Input validation error/);
    expect(uploads).toEqual([]);
  });

  it.each([
    [
      'a deck name over 512 characters',
      { options: { deckName: longName(513) } },
    ],
    [
      'a deck name nested over 20 levels',
      { options: { deckName: nestedName(21) } },
    ],
    ['more than 100 tags', { options: { tags: manyTags(101) } }],
    ['a tag over 100 characters', { options: { tags: [longName(101)] } }],
    ['a filename over 255 characters', { filename: `${longName(252)}.csv` }],
    [
      'a voice language over 35 characters',
      { options: { tts: { enabled: true, language: longName(36) } } },
    ],
    [
      'a url over 8192 characters',
      { url: `https://example.com/${longName(8192)}` },
    ],
  ])('refuses convert_to_deck with %s', async (_label, overrides) => {
    const { call, uploads } = await connect();

    const result = await call('convert_to_deck', {
      text: 'front,back\nATP,energy',
      filename: 'cells.csv',
      ...overrides,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Input validation error/);
    expect(uploads).toEqual([]);
  });

  it.each([
    ['a jobId', { jobId: longName(513) }],
    ['a key', { key: `${longName(509)}.apkg` }],
  ])(
    'refuses get_deck_preview with %s over 512 characters',
    async (_label, args) => {
      const { call, lookups } = await connect();

      const result = await call('get_deck_preview', args);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/Input validation error/);
      expect(lookups).toEqual([]);
    }
  );

  it('passes an ordinary create_deck call through unchanged at the limits', async () => {
    const { call, uploads } = await connect();

    const result = await call('create_deck', {
      cards,
      deckName: nestedName(20),
      options: { tags: [...manyTags(99), longName(100)] },
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ kind: 'processing' });
    expect(uploads).toHaveLength(1);
    expect(uploads[0].body).toMatchObject({
      deckName: nestedName(20),
      'global-tags': [...manyTags(99), longName(100)].join(','),
    });
  });

  it.each([
    ['512 characters', longName(512)],
    ['20 levels of nesting', nestedName(20)],
  ])('accepts a card subdeck of %s', (_label, deck) => {
    const server = buildMcpServer({
      owner: OWNER,
      locals: {},
      toolsService: {} as McpToolsService,
      recordToolCall: () => {},
      recordToolResult: () => {},
    });
    const schema = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { inputSchema: { safeParse(value: unknown): { success: boolean } } }
        >;
      }
    )._registeredTools.create_deck.inputSchema;

    expect(
      schema.safeParse({ cards: [{ ...cards[0], deck }], deckName: 'Spanish' })
    ).toMatchObject({ success: true });
  });

  it('passes an ordinary convert_to_deck call through unchanged', async () => {
    const { call, uploads } = await connect();

    const result = await call('convert_to_deck', {
      text: 'front,back\nATP,energy',
      filename: 'cells.csv',
      options: {
        noteType: 'basic-reversed',
        tags: ['biology', 'cells'],
        deckName: 'MS3::Cardio',
        tts: { enabled: true, language: 'ja-JP', side: 'front' },
      },
    });

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      kind: 'processing',
      jobId: 'job-1',
    });
    expect(uploads).toEqual([
      {
        filename: 'cells.csv',
        body: {
          cloze: 'false',
          'basic-reversed': 'true',
          'global-tags': 'biology,cells',
          deckName: 'MS3::Cardio',
          'tts-manual-lang': 'ja-JP',
          'tts-manual-side': 'front',
        },
      },
    ]);
  });

  it('passes an ordinary get_deck_preview call through to the owner lookup', async () => {
    const { call, lookups } = await connect();

    const result = await call('get_deck_preview', { jobId: JOB_ID });

    expect(result.structuredContent).toMatchObject({
      status: 'not_ready',
      reason: 'no_apkg_yet',
    });
    expect(lookups).toEqual([OWNER]);
  });
});
