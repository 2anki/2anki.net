import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { APIError } from '@anthropic-ai/sdk/core/error';
import { S3ServiceException } from '@aws-sdk/client-s3';
import type { Knex } from 'knex';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import { buildPhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import { freshPhotoTermsAccount } from '../../test/fakes/photoTermsAccount';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import {
  McpToolsService,
  type JobLister,
  type UploadEntrypoint,
} from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

const anthropicCreate = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: anthropicCreate };
  },
}));

const account = vi.hoisted(() => ({
  photosThisMonth: 0,
  disposableEmail: false,
  flagReadFails: false,
  boughtCredits: 0,
  creditsSpent: 0,
  creditReadFails: false,
  ankifyComp: false,
  boughtCreditReads: 0,
  creditReadUserIds: [] as number[],
}));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

vi.mock('../../data_layer/EventsRepository', () => ({
  EventsRepository: vi.fn().mockImplementation(function () {
    return { countByNameForUser: async () => account.photosThisMonth };
  }),
}));

vi.mock('../../data_layer/UsersRepository', async () => {
  const fakes = await import('../../test/fakes/photoTermsAccount');
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return { getCardUsage: async () => fakes.readCardUsage(account) };
    }),
  };
});

vi.mock('../../data_layer/createAiCreditReaders', async () => {
  const fakes = await import('../../test/fakes/photoTermsAccount');
  return { createAiCreditReaders: () => fakes.fakeCreditReaders(account) };
});

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const GENERIC_MESSAGE =
  'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.';

const SECRET_TABLE = 'secret_table';

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function databaseFault(): Error {
  return Object.assign(
    new Error(
      `insert into "uploads" ("owner") values ($1) - relation "${SECRET_TABLE}" does not exist`
    ),
    { code: '42P01' }
  );
}

function diskFault(): Error {
  return Object.assign(
    new Error(
      `ENOENT: no such file or directory, open '/srv/2anki/${SECRET_TABLE}/deck.apkg'`
    ),
    { code: 'ENOENT', errno: -2 }
  );
}

function claudeRateLimit(): Error {
  return APIError.generate(
    429,
    {
      type: 'error',
      error: {
        type: 'rate_limit_error',
        message: `This request would exceed the rate limit for your organization (${SECRET_TABLE}) of 400,000 input tokens per minute.`,
      },
    },
    undefined,
    new Headers({ 'request-id': 'req_011secret' })
  );
}

function s3AccessDenied(): Error {
  return new S3ServiceException({
    name: 'AccessDenied',
    $fault: 'client',
    $metadata: { httpStatusCode: 403, requestId: 'R3QSECRET' },
    message: `User: arn:aws:iam::123456789012:user/${SECRET_TABLE} is not authorized to perform: s3:GetObject`,
  });
}

function sqliteFault(): Error {
  return Object.assign(
    new Error(`SQLITE_ERROR: no such table: ${SECRET_TABLE}`),
    {
      code: 'SQLITE_ERROR',
    }
  );
}

function stripeKeyRejected(): Error {
  return Object.assign(
    new Error(
      `The provided key 'rk_live_${SECRET_TABLE}' does not have access to customers`
    ),
    { type: 'StripePermissionError' }
  );
}

const throwingUpload =
  (error: Error): UploadEntrypoint =>
  async () => {
    throw error;
  };

async function connect(options: {
  uploadEntry?: UploadEntrypoint;
  jobLister?: JobLister;
}) {
  const toolsService = new McpToolsService(
    options.jobLister ?? { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    options.uploadEntry ?? (() => undefined),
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
    owner: '7',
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
  return client;
}

function resultText(result: CallResult): string {
  return JSON.stringify(result);
}

describe('MCP tools keep internal error text out of the result', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(account, freshPhotoTermsAccount());
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['a database fault', databaseFault],
    ['a disk fault', diskFault],
  ])(
    'answers convert_to_deck with the generic message on %s',
    async (_label, fault) => {
      const client = await connect({ uploadEntry: throwingUpload(fault()) });

      const result = (await client.callTool({
        name: 'convert_to_deck',
        arguments: { text: '# Cells\n\n- What powers the cell? :: ATP' },
      })) as CallResult;

      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: 'text', text: GENERIC_MESSAGE }]);
      expect(resultText(result)).not.toContain(SECRET_TABLE);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(SECRET_TABLE)
      );
    }
  );

  it('answers create_deck with the generic message on a database fault', async () => {
    const client = await connect({
      uploadEntry: throwingUpload(databaseFault()),
    });

    const result = (await client.callTool({
      name: 'create_deck',
      arguments: {
        deckName: 'Cells',
        cards: [{ front: 'What powers the cell?', back: 'ATP' }],
      },
    })) as CallResult;

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: GENERIC_MESSAGE }]);
    expect(resultText(result)).not.toContain(SECRET_TABLE);
  });

  it.each([
    ['a database fault', databaseFault],
    ['an S3 access denial', s3AccessDenied],
    ['a SQLite fault', sqliteFault],
    ['a rejected Stripe key', stripeKeyRejected],
  ])(
    'answers get_deck_preview with its own fallback on %s',
    async (_label, fault) => {
      const client = await connect({
        jobLister: {
          getJobsByOwner: async () => {
            throw fault();
          },
        },
      });

      const result = (await client.callTool({
        name: 'get_deck_preview',
        arguments: { jobId: 'job-1' },
      })) as CallResult;

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        code: 'preview_failed',
        message: 'Could not load the deck.',
      });
      expect(resultText(result)).not.toContain(SECRET_TABLE);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining(SECRET_TABLE)
      );
    }
  );

  it('keeps the deliberate message when get_deck_preview finds no deck', async () => {
    const client = await connect({});

    const result = (await client.callTool({
      name: 'get_deck_preview',
      arguments: { jobId: 'job-1' },
    })) as CallResult;

    expect(result.structuredContent).toEqual({
      code: 'preview_failed',
      message: 'Deck not found.',
    });
  });

  it('answers photo_to_deck with its own fallback when the Claude API refuses', async () => {
    anthropicCreate.mockRejectedValue(claudeRateLimit());
    const client = await connect({});

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: ONE_PIXEL_PNG_BASE64 },
    })) as CallResult;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      code: 'photo_failed',
      message: 'Could not read cards from this photo.',
    });
    expect(resultText(result)).not.toContain(SECRET_TABLE);
    expect(resultText(result)).not.toContain('req_011secret');
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(SECRET_TABLE)
    );
  });

  it('keeps the deliberate message when photo_to_deck gets an unreadable image', async () => {
    const client = await connect({});

    const result = (await client.callTool({
      name: 'photo_to_deck',
      arguments: { image: 'not-an-image' },
    })) as CallResult;

    expect(result.structuredContent).toEqual({
      code: 'photo_failed',
      message: 'Unsupported image type. Use PNG, JPEG, WebP, or GIF.',
    });
    expect(result.content[0].text).toBe(
      'Unsupported image type. Use PNG, JPEG, WebP, or GIF.'
    );
  });
});
