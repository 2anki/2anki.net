import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  const persist = vi.fn(async () => 'owner-7-123-deck.apkg');
  const usersRepository = {
    getCardUsage: async () => ({ cards_used: 0 }),
    incrementCardUsage: async () => undefined,
    addCardUsageWithinLimit: async () => true,
    giveBackCardUsage: async () => undefined,
  } as unknown as UsersRepository;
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
    { persist } as unknown as DeckPersistence,
    buildPhotoToFlashcardsUseCase({} as Knex),
    usersRepository,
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
  return { call, uploads, lookups, persist };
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

  describe('with the deck writer skipped', () => {
    let priorWorkspaceBase: string | undefined;
    let priorSkip: string | undefined;
    let workspaceBase: string;

    beforeAll(() => {
      priorWorkspaceBase = process.env.WORKSPACE_BASE;
      priorSkip = process.env.SKIP_CREATE_DECK;
      workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-bounds-'));
      process.env.WORKSPACE_BASE = workspaceBase;
      process.env.SKIP_CREATE_DECK = '1';
    });

    afterAll(() => {
      if (priorWorkspaceBase == null) {
        delete process.env.WORKSPACE_BASE;
      } else {
        process.env.WORKSPACE_BASE = priorWorkspaceBase;
      }
      if (priorSkip == null) {
        delete process.env.SKIP_CREATE_DECK;
      } else {
        process.env.SKIP_CREATE_DECK = priorSkip;
      }
      fs.rmSync(workspaceBase, { recursive: true, force: true });
    });

    it.each([
      ['512 characters', longName(512)],
      ['20 levels of nesting', nestedName(20)],
    ])('builds create_deck with a card subdeck of %s', async (_label, deck) => {
      const { call, persist } = await connect();

      const result = await call('create_deck', {
        cards: [{ ...cards[0], deck }],
        deckName: 'Spanish',
      });

      expect(result.isError).toBeUndefined();
      expect(persist).toHaveBeenCalledTimes(1);
      const persisted = persist.mock.calls[0] as unknown as [
        string,
        string,
        string,
        Buffer,
      ];
      const decks = JSON.parse(persisted[3].toString('utf-8')) as {
        name: string;
      }[];
      expect(decks.map((entry) => entry.name)).toEqual([`Spanish::${deck}`]);
    });
  });

  it('refuses a deck name of 1000 :: separators on length alone', async () => {
    const { call, uploads } = await connect();

    const result = await call('create_deck', {
      cards,
      deckName: '::'.repeat(1000),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/512/);
    expect(result.content[0].text).not.toContain('levels of :: nesting');
    expect(uploads).toEqual([]);
  });

  it('tells the caller how to fix a deck name nested too deep', async () => {
    const { call } = await connect();

    const result = await call('create_deck', {
      cards,
      deckName: nestedName(21),
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(
      'This deck name has more than 20 levels of :: nesting. Use 20 or fewer.'
    );
  });

  it('passes a server-made deck key of about 200 characters to the owner lookup', async () => {
    const { call, lookups } = await connect();
    const key = `${OWNER}-1766671250000-${'a'.repeat(180)}.apkg`;

    const result = await call('get_deck_preview', { key });

    expect(result.content[0].text).not.toMatch(/Input validation error/);
    expect(lookups).toEqual([OWNER]);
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
