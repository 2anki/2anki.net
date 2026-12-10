import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type { IEventsRepository } from '../../data_layer/EventsRepository';
import {
  makeThrowawayEmailPhotoError,
  PhotoToFlashcardsUseCase,
} from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type UploadEntrypoint } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

const anthropicCreate = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: anthropicCreate };
  },
}));

const boughtCredits = vi.hoisted(() => ({ cover: false }));
vi.mock('../../lib/claude/aiSpendGuard', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/claude/aiSpendGuard')>()),
  withAiBudget: (_subject: unknown, run: () => Promise<unknown>) => run(),
}));

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const THROWAWAY_MESSAGE =
  "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.";

interface RecordedResult {
  tool: string;
  success: boolean;
  errorCode?: string;
  props?: Record<string, unknown>;
}

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function photoUseCase(options: {
  photosThisMonth: number;
  disposableEmail: boolean;
}): PhotoToFlashcardsUseCase {
  const events = {
    countByNameForUser: async () => options.photosThisMonth,
  } as unknown as IEventsRepository;
  const accounts = {
    isThrowawayAddress: async () => options.disposableEmail,
    boughtCreditsCover: async () => boughtCredits.cover,
  };
  return new PhotoToFlashcardsUseCase(events, accounts);
}

const answerOk: UploadEntrypoint = (_req, res) => {
  res.status(200);
};

async function connect(options: {
  owner?: string;
  locals?: Record<string, unknown>;
  photosThisMonth?: number;
  disposableEmail?: boolean;
  uploadEntry?: UploadEntrypoint;
}) {
  const results: RecordedResult[] = [];
  const toolsService = new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    options.uploadEntry ?? answerOk,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    photoUseCase({
      photosThisMonth: options.photosThisMonth ?? 0,
      disposableEmail: options.disposableEmail ?? false,
    }),
    {} as UsersRepository,
    { holdForPlan: async () => null },
    'https://mcp.test'
  );
  const server = buildMcpServer({
    owner: options.owner ?? '7',
    locals: options.locals ?? {},
    toolsService,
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
  return { client, results };
}

async function callPhotoToDeck(client: Client): Promise<CallResult> {
  return (await client.callTool({
    name: 'photo_to_deck',
    arguments: { image: ONE_PIXEL_PNG_BASE64 },
  })) as CallResult;
}

describe('photo_to_deck for a throwaway-email account', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    boughtCredits.cover = false;
    anthropicCreate.mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '[{"deck":"Cells","cards":[{"q":"What powers the cell?","a":"Mitochondria"}]}]',
        },
      ],
      usage: { input_tokens: 100, output_tokens: 20 },
      stop_reason: 'end_turn',
      model: 'claude-sonnet-5',
    });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['7', 'a'],
    ['8', 'b'],
  ])(
    'answers a free account (user %s, arm %s) with the throwaway terms and the plans link, with no model call',
    async (owner, arm) => {
      const { client, results } = await connect({
        owner,
        disposableEmail: true,
      });

      const result = await callPhotoToDeck(client);

      const message = `${THROWAWAY_MESSAGE} Plan details: https://2anki.net/pricing/?ref=mcp&k=photo&a=${arm}`;
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: message }]);
      expect(result.structuredContent).toEqual({
        code: 'photo_failed',
        message,
        status: 'not_created',
        reason: 'disposable_email',
      });
      expect(results).toEqual([
        {
          tool: 'photo_to_deck',
          success: false,
          errorCode: 'disposable_email',
          props: { returned_as_error: false },
        },
      ]);
      expect(anthropicCreate).not.toHaveBeenCalled();
    }
  );

  it('reads the photo for a throwaway-email account whose bought credits cover it', async () => {
    boughtCredits.cover = true;
    const { client, results } = await connect({ disposableEmail: true });

    const result = await callPhotoToDeck(client);

    expect(result.isError).not.toBe(true);
    expect(results[0]).toMatchObject({ tool: 'photo_to_deck', success: true });
    expect(anthropicCreate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a monthly plan, Auto Sync or a pass', { subscriber: true }],
    ['lifetime', { patreon: true }],
  ])(
    'reads the photo for a throwaway-email account on %s',
    async (_label, locals) => {
      const { client, results } = await connect({
        locals,
        disposableEmail: true,
        photosThisMonth: 50,
      });

      const result = await callPhotoToDeck(client);

      expect(result.isError).not.toBe(true);
      expect(results[0]).toMatchObject({ success: true });
      expect(result.content[0].text).not.toContain('throwaway');
    }
  );

  it('keeps the ordinary free account at the quota on the monthly photo limit answer', async () => {
    const { client, results } = await connect({ photosThisMonth: 5 });

    const result = await callPhotoToDeck(client);

    expect(result.structuredContent).toMatchObject({
      reason: 'monthly_photo_limit',
    });
    expect(result.content[0].text).toMatch(
      /^You've used all 5 free photos for this month\./
    );
    expect(results[0]).toMatchObject({ errorCode: 'monthly_photo_limit' });
  });

  it('reads the photo for an ordinary free account under the quota', async () => {
    const { client, results } = await connect({ photosThisMonth: 4 });

    await callPhotoToDeck(client);

    expect(results[0]).toMatchObject({ tool: 'photo_to_deck', success: true });
  });
});

describe('convert_to_deck when the upload path refuses a photo for a throwaway address', () => {
  it('answers not_created with the throwaway line and the plans link, not the monthly photo limit', async () => {
    const refusal = makeThrowawayEmailPhotoError();
    const { client, results } = await connect({
      uploadEntry: (_req, res) => {
        res.status(refusal.status).json({
          code: refusal.code,
          message: refusal.message,
          used: refusal.used,
          limit: refusal.limit,
        });
      },
    });

    const result = (await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: 'not really a png', filename: 'screenshot.png' },
    })) as CallResult;

    const message = `${THROWAWAY_MESSAGE} Plan details: https://2anki.net/pricing/?ref=mcp&k=photo&a=a`;
    expect(result.isError).not.toBe(true);
    expect(result.content[0].text).toBe(message);
    expect(result.structuredContent).toMatchObject({
      code: 'disposable_email',
      status: 'not_created',
      reason: 'disposable_email',
    });
    expect(results[0]).toMatchObject({
      tool: 'convert_to_deck',
      success: false,
      errorCode: 'disposable_email',
    });
  });
});
