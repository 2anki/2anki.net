import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type express from 'express';
import { vi } from 'vitest';

import type UsersRepository from '../../data_layer/UsersRepository';
import type ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../DownloadService';
import type StorageHandler from '../../lib/storage/StorageHandler';
import type { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { NotAPowerPointFileError } from '../../infrastracture/adapters/fileConversion/ConvertPPTToPDF';
import { sendErrorResponse } from '../../routes/middleware/ErrorHandler';
import type { DeckPersistence } from './McpDeckPersistence';
import { buildMcpServer } from './McpServerFactory';
import { McpToolsService, type UploadEntrypoint } from './McpToolsService';

vi.mock('../events/track', () => ({ track: vi.fn() }));

interface RecordedResult {
  tool: string;
  success: boolean;
  errorCode?: string;
}

const refuseAsNotAPowerPoint: UploadEntrypoint = (
  _req: express.Request,
  res: express.Response
) => {
  const refusal = new NotAPowerPointFileError();
  const rebuiltByWorker = Object.assign(new Error(refusal.message), {
    name: 'NotAPowerPointFileError',
  });
  sendErrorResponse(res, rebuiltByWorker);
};

async function connect() {
  const results: RecordedResult[] = [];
  const toolsService = new McpToolsService(
    { getJobsByOwner: async () => [] },
    {} as DownloadService,
    {} as ApkgPreviewService,
    refuseAsNotAPowerPoint,
    {} as StorageHandler,
    { persist: vi.fn() } as unknown as DeckPersistence,
    {} as PhotoToFlashcardsUseCase,
    {
      getCardUsage: async () => ({ cards_used: 0, disposable_email: false }),
    } as unknown as UsersRepository,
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
    recordToolResult: (tool, success, errorCode) =>
      results.push({ tool, success, errorCode }),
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

describe('convert_to_deck refusing a file that is not a PowerPoint', () => {
  it('records the tool result under the not_a_powerpoint code', async () => {
    const { client, results } = await connect();

    await client.callTool({
      name: 'convert_to_deck',
      arguments: { text: '<p>notes</p>', filename: 'slides.pptx' },
    });

    expect(results).toEqual([
      {
        tool: 'convert_to_deck',
        success: false,
        errorCode: 'not_a_powerpoint',
      },
    ]);
  });
});
