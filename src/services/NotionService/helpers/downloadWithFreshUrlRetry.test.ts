import { vi, type MockedFunction, type MockInstance } from 'vitest';
import { GetBlockResponse } from '@notionhq/client/build/src/api-endpoints';

import { downloadWithFreshUrlRetry } from './downloadWithFreshUrlRetry';
import { RemoteMediaDeadlineError } from './RemoteMediaDeadlineError';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';
import NotionAPIWrapper from '../NotionAPIWrapper';

const mockedDownload: MockedFunction<(url: string) => Promise<Buffer | null>> =
  vi.fn();

const makeApi = (freshBlock: GetBlockResponse): NotionAPIWrapper =>
  ({
    getBlock: vi.fn(async () => freshBlock),
  }) as unknown as NotionAPIWrapper;

describe('downloadWithFreshUrlRetry', () => {
  let warn: MockInstance;
  let info: MockInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    info.mockRestore();
  });

  test('returns bytes on the first download without re-fetching the block', async () => {
    const bytes = Buffer.from('first-try');
    mockedDownload.mockResolvedValueOnce(bytes);
    const api = makeApi({} as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/expiring.png',
      sourceType: 'file',
      extractFreshUrl: () => 'https://notion.s3/fresh.png',
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'downloaded', contents: bytes });
    expect(mockedDownload).toHaveBeenCalledTimes(1);
    expect(api.getBlock).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  test('re-resolves a fresh signed URL and retries once when the first download fails', async () => {
    const recovered = Buffer.from('recovered-bytes');
    mockedDownload.mockResolvedValueOnce(null).mockResolvedValueOnce(recovered);
    const freshBlock = { id: 'block-1' } as GetBlockResponse;
    const api = makeApi(freshBlock);
    const extractFreshUrl = vi.fn(() => 'https://notion.s3/fresh.png');

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/expired.png',
      sourceType: 'file',
      extractFreshUrl,
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'downloaded', contents: recovered });
    expect(api.getBlock).toHaveBeenCalledWith('block-1');
    expect(extractFreshUrl).toHaveBeenCalledWith(freshBlock);
    expect(mockedDownload).toHaveBeenNthCalledWith(
      1,
      'https://notion.s3/expired.png'
    );
    expect(mockedDownload).toHaveBeenNthCalledWith(
      2,
      'https://notion.s3/fresh.png'
    );
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Recovered'));
    expect(warn).not.toHaveBeenCalled();
  });

  test('does not retry external assets — their URLs do not expire', async () => {
    mockedDownload.mockResolvedValueOnce(null);
    const api = makeApi({} as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://third-party.example/asset.png',
      sourceType: 'external',
      extractFreshUrl: () => 'https://third-party.example/asset.png',
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(api.getBlock).not.toHaveBeenCalled();
    expect(mockedDownload).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Skipping media fetch')
    );
    expect(info).not.toHaveBeenCalled();
  });

  test('retries at most once — a second expiry yields null, not a third fetch', async () => {
    mockedDownload.mockResolvedValue(null);
    const api = makeApi({ id: 'block-1' } as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/expired.png',
      sourceType: 'file',
      extractFreshUrl: () => 'https://notion.s3/still-expired.png',
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(api.getBlock).toHaveBeenCalledTimes(1);
    expect(mockedDownload).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Skipping media fetch')
    );
    expect(info).not.toHaveBeenCalled();
  });

  test('gives up gracefully when the fresh block yields no URL', async () => {
    mockedDownload.mockResolvedValueOnce(null);
    const api = makeApi({ id: 'block-1' } as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/expired.png',
      sourceType: 'file',
      extractFreshUrl: () => null,
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(api.getBlock).toHaveBeenCalledTimes(1);
    expect(mockedDownload).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Skipping media fetch')
    );
    expect(info).not.toHaveBeenCalled();
  });

  test('skips a file over its download limit without asking Notion for a fresh link', async () => {
    const download = vi.fn(async () => {
      throw new RemoteMediaTooLargeError(10);
    });
    const api = makeApi({ id: 'block-1' } as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/huge.png',
      sourceType: 'file',
      extractFreshUrl: () => 'https://notion.s3/fresh.png',
      download,
    });

    expect(result).toEqual({ kind: 'over_limit' });
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith('https://notion.s3/huge.png');
    expect(api.getBlock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'Skipping media fetch for Notion block block-1 — the file is over its 10 byte download limit'
    );
  });

  test('skips a file that takes longer than its time limit without asking Notion for a fresh link', async () => {
    const download = vi.fn(async () => {
      throw new RemoteMediaDeadlineError(900_000);
    });
    const api = makeApi({ id: 'block-1' } as GetBlockResponse);

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/slow.mp3',
      sourceType: 'file',
      extractFreshUrl: () => 'https://notion.s3/fresh.mp3',
      download,
    });

    expect(result).toEqual({ kind: 'over_limit' });
    expect(download).toHaveBeenCalledTimes(1);
    expect(api.getBlock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'Skipping media fetch for Notion block block-1 — the download took longer than its 900 s limit'
    );
  });

  test('rethrows any other download failure', async () => {
    mockedDownload.mockRejectedValueOnce(new Error('socket hang up'));
    const api = makeApi({} as GetBlockResponse);

    await expect(
      downloadWithFreshUrlRetry({
        api,
        blockId: 'block-1',
        url: 'https://notion.s3/expired.png',
        sourceType: 'file',
        extractFreshUrl: () => 'https://notion.s3/fresh.png',
        download: mockedDownload,
      })
    ).rejects.toThrow('socket hang up');
    expect(api.getBlock).not.toHaveBeenCalled();
  });

  test('gives up gracefully when re-fetching the block throws', async () => {
    mockedDownload.mockResolvedValueOnce(null);
    const api = {
      getBlock: vi.fn(async () => {
        throw new Error('notion unreachable');
      }),
    } as unknown as NotionAPIWrapper;

    const result = await downloadWithFreshUrlRetry({
      api,
      blockId: 'block-1',
      url: 'https://notion.s3/expired.png',
      sourceType: 'file',
      extractFreshUrl: () => 'https://notion.s3/fresh.png',
      download: mockedDownload,
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(mockedDownload).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Skipping media fetch')
    );
    expect(info).not.toHaveBeenCalled();
  });
});
