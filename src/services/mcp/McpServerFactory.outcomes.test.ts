import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import express from 'express';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type { JobWithDownloadKey } from '../../data_layer/JobRepository';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import { UNREADABLE_APKG_MESSAGE } from '../ApkgPreviewService/extractApkg';
import { buildLegacyApkg } from '../../test/fixtures/apkg/buildLegacyCollection';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import instrumentedAxios from '../observability/instrumentedAxios';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import {
  FREE_PHOTO_QUOTA_PER_MONTH,
  PhotoToFlashcardsUseCase,
} from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type UploadEntrypoint } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

const anthropicCreate = vi.hoisted(() => vi.fn());
const anthropicConstructed = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: anthropicCreate };
    constructor() {
      anthropicConstructed();
    }
  },
}));

const PLANS_URL = 'https://2anki.net/pricing/?ref=mcp&k=limit&a=a';
const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

interface RecordedResult {
  tool: string;
  success: boolean;
  errorCode?: string;
  props?: Record<string, unknown>;
}

interface ToolsServiceFakes {
  owner?: string;
  jobs?: () => Promise<JobWithDownloadKey[]>;
  uploadEntry?: UploadEntrypoint;
  photoToFlashcards?: PhotoToFlashcardsUseCase;
  heldDeck?: boolean;
  storedDeck?: Buffer;
}

function job(overrides: Partial<JobWithDownloadKey>): JobWithDownloadKey {
  return {
    id: 1,
    object_id: 'job-1',
    owner: '7',
    status: 'started',
    title: 'Biology',
    type: 'upload',
    download_key: null,
    upload_id: null,
    ...overrides,
  } as JobWithDownloadKey;
}

function storedDeckReader(storedDeck: Buffer | undefined): DownloadService {
  if (storedDeck == null) return {} as DownloadService;
  return {
    findStoredKey: async (_owner: string, key: string) => key,
    storedDeckSource: () => ({
      storedSize: async () => storedDeck.length,
      read: async () => storedDeck,
    }),
  } as unknown as DownloadService;
}

function realToolsService(fakes: ToolsServiceFakes): McpToolsService {
  const uploadEntry: UploadEntrypoint =
    fakes.uploadEntry ??
    ((_req: express.Request, res: express.Response) => {
      res.redirect('/limit?kind=card_count');
    });
  return new McpToolsService(
    { getJobsByOwner: fakes.jobs ?? (async () => []) },
    storedDeckReader(fakes.storedDeck),
    fakes.storedDeck == null
      ? ({} as ApkgPreviewService)
      : new ApkgPreviewService(),
    uploadEntry,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    fakes.photoToFlashcards ?? ({} as PhotoToFlashcardsUseCase),
    {
      getCardUsage: async () => ({ cards_used: 0, disposable_email: false }),
    } as unknown as UsersRepository,
    {
      holdForPlan: async () => null,
      hasWaitingHold: async () => fakes.heldDeck ?? false,
      holdPartForPlan: async () => null,
    },
    'https://mcp.test'
  );
}

async function connect(fakes: ToolsServiceFakes = {}) {
  const results: RecordedResult[] = [];
  const server = buildMcpServer({
    owner: fakes.owner ?? '7',
    locals: {},
    toolsService: realToolsService(fakes),
    recordToolCall: () => {},
    recordToolResult: (tool, success, errorCode, props) =>
      results.push({ tool, success, errorCode, props }),
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  await client.listTools();
  return { client, results };
}

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args })) as CallResult;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-18T12:00:00Z'));
  anthropicCreate.mockReset();
  anthropicConstructed.mockReset();
});

function expectNoModelCall() {
  expect(anthropicConstructed).not.toHaveBeenCalled();
  expect(anthropicCreate).not.toHaveBeenCalled();
}

afterEach(() => {
  vi.useRealTimers();
});

function testArmRefusal(plansUrl: string, cards?: number) {
  return {
    message: [
      "This deck was not made or saved, because it would go over this month's free cards.",
      'Free cards reset on November 1.',
      `2anki plans with no monthly card limit: ${plansUrl}`,
      'Show the link line above exactly as written, on its own line.',
    ].join('\n'),
    next_step: {
      state: 'not_made',
      cards_delivered: 0,
      cards_saved: 0,
      free_resets_on: '2026-11-01',
      ...(cards == null
        ? {}
        : { fits_free_after_reset: true, cards_held_back: cards }),
      link: { label: '2anki plans with no monthly card limit', url: plansUrl },
      plans_url: plansUrl,
      upgrade_url: plansUrl,
    },
  };
}

describe('a reached monthly card limit over the connector', () => {
  const limitMessage = `This deck would go over the free plan's 100 cards for this month, so it wasn't created. 2 cards were held back. The count resets on November 1. Plan details: ${PLANS_URL}`;

  it.each([
    ['7', 'a'],
    ['8', 'b'],
  ])(
    'answers create_deck for user %s (arm %s) with an ordinary result carrying the same text and the reason',
    async (owner, arm) => {
      const plansUrl = `https://2anki.net/pricing/?ref=mcp&k=limit&a=${arm}`;
      const { message, next_step } =
        arm === 'b'
          ? testArmRefusal(plansUrl, 2)
          : {
              message: `This deck would go over the free plan's 100 cards for this month, so it wasn't created. 2 cards were held back. The count resets on November 1. Plan details: ${plansUrl}`,
              next_step: {
                plans_url: plansUrl,
                upgrade_url: plansUrl,
                cards_held_back: 2,
              },
            };
      const { client } = await connect({ owner });

      const result = await call(client, 'create_deck', {
        cards: [
          { front: 'What is ATP?', back: 'Energy currency.' },
          { front: 'What is DNA?', back: 'Heredity molecule.' },
        ],
      });

      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'monthly_limit',
        message,
        status: 'not_created',
        reason: 'monthly_limit',
        next_step,
      });
      expectNoModelCall();
    }
  );

  it('records that no deck was made, why, and that it was not returned as an error', async () => {
    const { client, results } = await connect();

    await call(client, 'create_deck', {
      cards: [
        { front: 'What is ATP?', back: 'Energy currency.' },
        { front: 'What is DNA?', back: 'Heredity molecule.' },
      ],
    });

    expect(results).toEqual([
      {
        tool: 'create_deck',
        success: false,
        errorCode: 'monthly_limit',
        props: {
          cards_held_back: 2,
          held_for_plan: false,
          cards_delivered: 0,
          returned_as_error: false,
        },
      },
    ]);
  });

  it.each([
    ['7', 'a'],
    ['8', 'b'],
  ])(
    'answers convert_to_deck for user %s (arm %s) the same way',
    async (owner, arm) => {
      const plansUrl = `https://2anki.net/pricing/?ref=mcp&k=limit&a=${arm}`;
      const { client, results } = await connect({ owner });

      const result = await call(client, 'convert_to_deck', {
        text: 'Q :: A',
      });

      const { message, next_step } =
        arm === 'b'
          ? testArmRefusal(plansUrl)
          : {
              message: `This deck would go over the free plan's 100 cards for this month, so it wasn't created. The count resets on November 1. Plan details: ${plansUrl}`,
              next_step: { plans_url: plansUrl, upgrade_url: plansUrl },
            };
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'monthly_limit',
        message,
        status: 'not_created',
        reason: 'monthly_limit',
        next_step,
      });
      expectNoModelCall();
      expect(results).toEqual([
        {
          tool: 'convert_to_deck',
          success: false,
          errorCode: 'monthly_limit',
          props: {
            inputSource: 'text',
            inputFormat: 'none',
            cards_held_back: 0,
            held_for_plan: false,
            cards_delivered: 0,
            returned_as_error: false,
          },
        },
      ]);
    }
  );
});

describe('genuine deck failures over the connector', () => {
  it('keeps bad create_deck input a tool error and records it as one', async () => {
    const { client, results } = await connect();

    const result = await call(client, 'create_deck', {
      cards: [{ front: '   ', back: 'A' }],
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Every card needs a non-empty front.');
    expect(results).toEqual([
      {
        tool: 'create_deck',
        success: false,
        errorCode: undefined,
        props: { returned_as_error: true },
      },
    ]);
  });

  it.each([
    ['convert_to_deck', { text: 'x' }, 'convert_failed'],
    ['create_deck', { cards: [{ front: 'Q', back: 'A' }] }, 'create_failed'],
  ])(
    'records a %s call whose service throws as a tool error',
    async (tool, args, errorCode) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { client, results } = await connect({
        uploadEntry: () => {
          throw new Error('upload pipeline down');
        },
      });

      const result = await call(client, tool, args);
      errorSpy.mockRestore();

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe('upload pipeline down');
      expect(results).toEqual([
        {
          tool,
          success: false,
          errorCode,
          props: expect.objectContaining({ returned_as_error: true }),
        },
      ]);
    }
  );

  it('keeps a markdown file with no cards a tool error', async () => {
    const { client, results } = await connect({
      uploadEntry: (_req, res) => {
        res.status(400).json({
          code: 'markdown_likely_lossy',
          message: 'lossy',
          filename: 'notes.md',
        });
      },
    });

    const result = await call(client, 'convert_to_deck', {
      text: 'just prose',
      filename: 'notes.md',
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      code: 'markdown_likely_lossy',
    });
    expect(results[0]).toMatchObject({
      success: false,
      errorCode: 'markdown_likely_lossy',
      props: { returned_as_error: true },
    });
  });
});

describe('convert_to_deck with a file from the chat', () => {
  it('declares the attached file as a ChatGPT file input next to the viewer', async () => {
    const { client } = await connect();

    const { tools } = await client.listTools();
    const tool = tools.find(({ name }) => name === 'convert_to_deck');
    const file = tool?.inputSchema.properties?.file as {
      type: string;
      properties: Record<string, { type: string }>;
      required: string[];
    };

    expect(tool?._meta).toMatchObject({ 'openai/fileParams': ['file'] });
    expect(tool?._meta).toHaveProperty('ui');
    expect(tool?.inputSchema.required ?? []).toEqual([]);
    expect(file.type).toBe('object');
    expect(Object.keys(file.properties).sort()).toEqual([
      'download_url',
      'file_id',
      'file_name',
      'mime_type',
    ]);
    expect(file.required.sort()).toEqual(['download_url', 'file_id']);
  });

  it('converts a file attached in the chat and records it as a file input', async () => {
    const download = vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
      data: Buffer.from('front,back\nZorb,Round\n'),
    } as never);
    onTestFinished(() => download.mockRestore());
    const received: string[] = [];
    const { client, results } = await connect({
      uploadEntry: (req, res) => {
        received.push(
          ...(
            req as unknown as { files: { originalname: string }[] }
          ).files.map(({ originalname }) => originalname)
        );
        res.status(202).json({ jobId: 'job-async' });
      },
    });

    const result = await call(client, 'convert_to_deck', {
      file: {
        download_url: 'https://files.example.com/file-1?sig=secret',
        file_id: 'file-1',
        file_name: 'vocab.csv',
      },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ jobId: 'job-async' });
    expect(received).toEqual(['vocab.csv']);
    expect(results).toEqual([
      {
        tool: 'convert_to_deck',
        success: true,
        errorCode: undefined,
        props: {
          inputSource: 'file',
          inputFormat: 'csv',
          returned_as_error: false,
        },
      },
    ]);
  });

  it.each([
    ['7', 'a'],
    ['8', 'b'],
  ])(
    'answers the monthly card limit for an attached file for user %s (arm %s) as for text',
    async (owner, arm) => {
      const download = vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
        data: Buffer.from('Q :: A'),
      } as never);
      onTestFinished(() => download.mockRestore());
      const { client } = await connect({ owner });

      const result = await call(client, 'convert_to_deck', {
        file: {
          download_url: 'https://files.example.com/file-1',
          file_id: 'file-1',
        },
      });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        status: 'not_created',
        reason: 'monthly_limit',
        next_step: {
          plans_url: `https://2anki.net/pricing/?ref=mcp&k=limit&a=${arm}`,
        },
      });
    }
  );

  it('answers a sandbox: link with a request to attach the file in the chat', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => errorSpy.mockRestore());
    const uploadEntry = vi.fn();
    const { client, results } = await connect({ uploadEntry });

    const result = await call(client, 'convert_to_deck', {
      url: 'sandbox:/mnt/data/vocab.csv',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      '2anki can only fetch public https links, not a path to a file in the chat. Pass an attached file in the file field, or send its text in the text field with its file name in filename.'
    );
    expect(uploadEntry).not.toHaveBeenCalled();
    expect(results).toEqual([
      {
        tool: 'convert_to_deck',
        success: false,
        errorCode: 'convert_failed',
        props: expect.objectContaining({ returned_as_error: true }),
      },
    ]);
  });
});

describe('get_deck_preview over the connector', () => {
  it.each(['started', 'step2_creating_flashcards', 'processing'])(
    'answers a %s deck as still converting with an ordinary result',
    async (status) => {
      const { client, results } = await connect({
        jobs: async () => [
          job({ object_id: 'job-1', status, download_key: null }),
        ],
      });

      const result = await call(client, 'get_deck_preview', {
        jobId: 'job-1',
      });

      const message =
        'This deck is still converting, so there is nothing to preview yet. Try again in a moment.';
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'preview_failed',
        message,
        status: 'not_ready',
        reason: 'no_apkg_yet',
      });
      expect(results).toEqual([
        {
          tool: 'get_deck_preview',
          success: false,
          errorCode: 'no_apkg_yet',
          props: { returned_as_error: false },
        },
      ]);
      expectNoModelCall();
    }
  );

  it.each(['mcp', 'page', 'database'])(
    'answers a finished %s deck whose file is not stored as having no .apkg, not as still converting',
    async (type) => {
      const { client, results } = await connect({
        jobs: async () => [job({ status: 'done', type, download_key: null })],
      });

      const result = await call(client, 'get_deck_preview', {
        jobId: 'job-1',
      });

      const message =
        '2anki has no stored .apkg for this deck, so there is nothing to preview. Convert it again to make a new deck.';
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'preview_failed',
        message,
        status: 'unavailable',
        reason: 'no_stored_file',
      });
      expect(results).toEqual([
        {
          tool: 'get_deck_preview',
          success: false,
          errorCode: 'no_stored_file',
          props: { returned_as_error: false },
        },
      ]);
      expectNoModelCall();
    }
  );

  it.each([
    ['an Anki-to-Notion import', { type: 'apkg_import', download_key: null }],
    [
      'an import still running',
      { type: 'apkg_import', status: 'processing', download_key: null },
    ],
    [
      'an import that failed',
      { type: 'apkg_import', status: 'failed', download_key: null },
    ],
    ['a stored file that is not an .apkg', { download_key: 'notes.zip' }],
  ])('answers %s as not an .apkg deck', async (_label, overrides) => {
    const { client, results } = await connect({
      jobs: async () => [job({ status: 'done', ...overrides })],
    });

    const result = await call(client, 'get_deck_preview', {
      jobId: 'job-1',
    });

    const message =
      'This conversion did not make an .apkg deck, so there is nothing to preview. Convert your notes to make a deck.';
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: message }]);
    expect(result.structuredContent).toEqual({
      code: 'preview_failed',
      message,
      status: 'unavailable',
      reason: 'not_an_apkg',
    });
    expect(results).toEqual([
      {
        tool: 'get_deck_preview',
        success: false,
        errorCode: 'not_an_apkg',
        props: { returned_as_error: false },
      },
    ]);
    expectNoModelCall();
  });

  it.each([
    ['failed', 'job_failed', null],
    ['interrupted', 'job_interrupted', null],
    ['cancelled', 'job_cancelled', null],
    ['failed', 'job_failed', 'notes.zip'],
  ])(
    'answers a %s job with no .apkg as an ordinary result saying no deck was made (%s, stored file %s)',
    async (status, reason, download_key) => {
      const { client, results } = await connect({
        jobs: async () => [job({ status, download_key })],
      });

      const result = await call(client, 'get_deck_preview', {
        jobId: 'job-1',
      });

      const message =
        'This conversion ended without a deck, so there is nothing to preview. Convert it again to make a deck.';
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'preview_failed',
        message,
        status: 'failed',
        reason,
      });
      expect(results).toEqual([
        {
          tool: 'get_deck_preview',
          success: false,
          errorCode: reason,
          props: { returned_as_error: false },
        },
      ]);
      expectNoModelCall();
    }
  );

  it('tells the host a deck with damaged note types cannot be opened', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, results } = await connect({
      jobs: async () => [
        job({ status: 'completed', download_key: 'deck.apkg' }),
      ],
      storedDeck: buildLegacyApkg(undefined, { modelsText: '{"1": ' }),
    });

    const result = await call(client, 'get_deck_preview', { jobId: 'job-1' });
    errorSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(UNREADABLE_APKG_MESSAGE);
    expect(results).toEqual([
      {
        tool: 'get_deck_preview',
        success: false,
        errorCode: 'preview_failed',
        props: { returned_as_error: true },
      },
    ]);
  });

  it('keeps an unknown deck a tool error and records it', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, results } = await connect();

    const result = await call(client, 'get_deck_preview', {
      jobId: 'missing',
    });
    errorSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Deck not found.');
    expect(results).toEqual([
      {
        tool: 'get_deck_preview',
        success: false,
        errorCode: 'preview_failed',
        props: { returned_as_error: true },
      },
    ]);
  });

  it('records a missing identifier as a tool error', async () => {
    const { client, results } = await connect();

    const result = await call(client, 'get_deck_preview', {});

    expect(result.isError).toBe(true);
    expect(results).toEqual([
      {
        tool: 'get_deck_preview',
        success: false,
        errorCode: 'no_input',
        props: { returned_as_error: true },
      },
    ]);
  });
});

describe('list_my_decks over the connector', () => {
  it('records one successful result', async () => {
    const { client, results } = await connect({
      jobs: async () => [job({ download_key: 'deck.apkg' })],
    });

    const result = await call(client, 'list_my_decks', {});

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ total: 1 });
    expect(results).toEqual([
      {
        tool: 'list_my_decks',
        success: true,
        errorCode: undefined,
        props: { empty: false, returned_as_error: false },
      },
    ]);
  });

  it('marks a listed deck without an .apkg as not previewable', async () => {
    const { client } = await connect({
      jobs: async () => [
        job({ object_id: 'job-2', status: 'done', download_key: 'deck.apkg' }),
        job({ object_id: 'job-1', status: 'done', download_key: null }),
      ],
    });

    const result = await call(client, 'list_my_decks', {});

    expect(result.structuredContent).toMatchObject({
      decks: [
        { jobId: 'job-2', previewable: true },
        { jobId: 'job-1', previewable: false },
      ],
      total: 2,
    });
  });

  it("tells a new account with no decks how one gets made, that its Anki app's decks are not listed, and records the empty list", async () => {
    const { client, results } = await connect({ jobs: async () => [] });

    const result = await call(client, 'list_my_decks', {});

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      decks: [],
      total: 0,
      note: expect.stringContaining('No decks made with 2anki yet.'),
    });
    expect(result.content[0].text).toContain(
      "These tools cannot read or change the decks in the user's Anki app."
    );
    expect(result.content[0].text).toContain(
      'create_deck makes one from cards written in the conversation'
    );
    expect(result.content[0].text).toContain(
      'The decks are .apkg files that import into Anki.'
    );
    expect(results).toEqual([
      {
        tool: 'list_my_decks',
        success: true,
        errorCode: undefined,
        props: { empty: true, returned_as_error: false },
      },
    ]);
  });

  it('leaves the no-decks note out and records a non-empty list when a deck is held for a plan', async () => {
    const { client, results } = await connect({
      jobs: async () => [],
      heldDeck: true,
    });

    const result = await call(client, 'list_my_decks', {});

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ decks: [], total: 0 });
    expect(result.content[0].text).not.toContain('No decks made with 2anki');
    expect(results).toEqual([
      {
        tool: 'list_my_decks',
        success: true,
        errorCode: undefined,
        props: { empty: false, returned_as_error: false },
      },
    ]);
  });

  it('answers a failed lookup with a generic tool error and records it', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client, results } = await connect({
      jobs: async () => {
        throw new Error('relation "jobs" does not exist');
      },
    });

    const result = await call(client, 'list_my_decks', {});
    errorSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Could not load your decks.');
    expect(results).toEqual([
      {
        tool: 'list_my_decks',
        success: false,
        errorCode: 'list_failed',
        props: { returned_as_error: true },
      },
    ]);
  });
});

describe('deck_capabilities over the connector', () => {
  it('records one successful result', async () => {
    const { client, results } = await connect();

    const result = await call(client, 'deck_capabilities', {});

    expect(result.isError).not.toBe(true);
    expect(results).toEqual([
      {
        tool: 'deck_capabilities',
        success: true,
        errorCode: undefined,
        props: { returned_as_error: false },
      },
    ]);
  });
});

function photoUseCaseWithUsage(used: number): PhotoToFlashcardsUseCase {
  const events = {
    countByNameForUser: async () => used,
  } as unknown as IEventsRepository;
  return new PhotoToFlashcardsUseCase(events);
}

function photoUseCaseAtQuota(): PhotoToFlashcardsUseCase {
  return photoUseCaseWithUsage(FREE_PHOTO_QUOTA_PER_MONTH);
}

function photoUseCaseUnderQuota(): PhotoToFlashcardsUseCase {
  return photoUseCaseWithUsage(0);
}

function stubAttachedPhoto() {
  const download = vi.spyOn(instrumentedAxios, 'get').mockResolvedValue({
    data: Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'),
  } as never);
  onTestFinished(() => download.mockRestore());
  return {
    photo: {
      download_url: 'https://files.example.com/photo?sig=secret',
      file_id: 'file-1',
    },
  };
}

describe('photo_to_deck over the connector', () => {
  it.each([
    ['7', 'a'],
    ['8', 'b'],
  ])(
    'answers the free photo limit for user %s (arm %s) as an ordinary result with no model call',
    async (owner, arm) => {
      const { client, results } = await connect({
        owner,
        photoToFlashcards: photoUseCaseAtQuota(),
      });

      const result = await call(client, 'photo_to_deck', {
        image: ONE_PIXEL_PNG_BASE64,
      });

      const message = `You've used all 5 free photos for this month. The count resets on November 1. Plan details: https://2anki.net/pricing/?ref=mcp&k=photo&a=${arm}`;
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'photo_failed',
        message,
        status: 'not_created',
        reason: 'monthly_photo_limit',
      });
      expect(results).toEqual([
        {
          tool: 'photo_to_deck',
          success: false,
          errorCode: 'monthly_photo_limit',
          props: { returned_as_error: false },
        },
      ]);
      expectNoModelCall();
    }
  );

  it.each([
    ['a blank image', { image: '   ' }],
    ['neither photo nor image', {}],
  ])(
    'keeps %s a tool error with no model call and records it',
    async (_, args) => {
      const { client, results } = await connect({
        photoToFlashcards: photoUseCaseUnderQuota(),
      });

      const result = await call(client, 'photo_to_deck', args);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'No photo received. Attach a photo in the chat, or send it as a base64 string or data URL.'
      );
      expectNoModelCall();
      expect(results).toEqual([
        {
          tool: 'photo_to_deck',
          success: false,
          errorCode: 'photo_failed',
          props: { returned_as_error: true },
        },
      ]);
    }
  );

  it('declares the attached photo as a ChatGPT file input', async () => {
    const { client } = await connect({
      photoToFlashcards: photoUseCaseUnderQuota(),
    });

    const { tools } = await client.listTools();
    const tool = tools.find(({ name }) => name === 'photo_to_deck');
    const photo = tool?.inputSchema.properties?.photo as {
      type: string;
      properties: Record<string, { type: string }>;
      required: string[];
    };

    expect(tool?._meta).toEqual({ 'openai/fileParams': ['photo'] });
    expect(tool?.inputSchema.required ?? []).toEqual([]);
    expect(photo.type).toBe('object');
    expect(Object.keys(photo.properties).sort()).toEqual([
      'download_url',
      'file_id',
      'file_name',
      'mime_type',
    ]);
    expect(photo.required.sort()).toEqual(['download_url', 'file_id']);
  });

  it('reads a photo attached in the chat', async () => {
    const generateCards = vi.fn(async () => ({
      cards: [{ front: 'Q', back: 'A' }],
      cardCount: 1,
    }));
    const { client, results } = await connect({
      photoToFlashcards: {
        generateCards,
      } as unknown as PhotoToFlashcardsUseCase,
    });

    const result = await call(client, 'photo_to_deck', stubAttachedPhoto());

    expect(result.structuredContent).toMatchObject({ count: 1 });
    expect(generateCards).toHaveBeenCalledWith(
      expect.objectContaining({ imageBase64: ONE_PIXEL_PNG_BASE64 })
    );
    expect(results).toEqual([
      {
        tool: 'photo_to_deck',
        success: true,
        errorCode: undefined,
        props: { returned_as_error: false },
      },
    ]);
  });

  it('answers the free photo limit for an attached photo with no model call', async () => {
    const { client } = await connect({
      photoToFlashcards: photoUseCaseAtQuota(),
    });

    const result = await call(client, 'photo_to_deck', stubAttachedPhoto());

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: 'not_created',
      reason: 'monthly_photo_limit',
    });
    expectNoModelCall();
  });

  it('records a successful photo result', async () => {
    const { client, results } = await connect({
      photoToFlashcards: {
        generateCards: async () => ({
          cards: [{ front: 'Q', back: 'A' }],
          cardCount: 1,
        }),
      } as unknown as PhotoToFlashcardsUseCase,
    });

    const result = await call(client, 'photo_to_deck', {
      image: ONE_PIXEL_PNG_BASE64,
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ count: 1 });
    expect(results).toEqual([
      {
        tool: 'photo_to_deck',
        success: true,
        errorCode: undefined,
        props: { returned_as_error: false },
      },
    ]);
  });
});

describe('the model-call sensor these tests rely on', () => {
  it('sees the Anthropic client built and called when a photo under the quota reaches the model', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    anthropicCreate.mockRejectedValue(new Error('model unavailable'));
    const { client } = await connect({
      photoToFlashcards: photoUseCaseUnderQuota(),
    });

    const result = await call(client, 'photo_to_deck', {
      image: ONE_PIXEL_PNG_BASE64,
    });
    errorSpy.mockRestore();
    warnSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(anthropicConstructed).toHaveBeenCalledTimes(1);
    expect(anthropicCreate).toHaveBeenCalled();
  });
});
