import { onTestFinished, vi, type Mock, type Mocked } from 'vitest';
import axios, { type AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { MCP_URL_FETCH_DEADLINE_MS, McpToolsService } from './McpToolsService';
import { DeadlineExceededError } from '../NotionService/blocks/media/BlockBookmark/hooks/withDeadline';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    default: { get: vi.fn(), isAxiosError: actual.isAxiosError },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedAxios = axios as Mocked<typeof axios>;
const mockedLookup = dns.promises.lookup as Mock;

const pendingUntilAborted = (_url: string, config?: AxiosRequestConfig) =>
  new Promise<never>((_resolve, reject) => {
    config?.signal?.addEventListener?.('abort', () =>
      reject(new Error('canceled'))
    );
  });

function serviceWithUpload(uploadEntry: Mock) {
  return new McpToolsService(
    {} as never,
    {} as never,
    {} as never,
    uploadEntry,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    'https://2anki.example'
  );
}

describe('McpToolsService.convertToDeck url deadline', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  it('aborts the request to a url host that never answers', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mockedAxios.get.mockImplementation(pendingUntilAborted);
    const uploadEntry = vi.fn();
    const service = serviceWithUpload(uploadEntry);

    const outcome = service.convertToDeck(
      { url: 'https://slow.example.com/notes.md' },
      'owner',
      {}
    );
    const settled = expect(outcome).rejects.toBeInstanceOf(
      DeadlineExceededError
    );
    await vi.advanceTimersByTimeAsync(MCP_URL_FETCH_DEADLINE_MS);

    await settled;
    const config = mockedAxios.get.mock.calls[0][1];
    expect(config?.signal?.aborted).toBe(true);
    expect(uploadEntry).not.toHaveBeenCalled();
  });
});
