import { vi, type Mock, type Mocked } from 'vitest';
import axios, { AxiosError } from 'axios';
import dns from 'dns';

import { downloadMediaOrSkip } from './downloadMediaOrSkip';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    default: {
      get: vi.fn(),
      isAxiosError: actual.isAxiosError,
    },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedAxios = axios as Mocked<typeof axios>;
const LIMITS = { maxBytes: 10, deadlineMs: 60_000 };
const mockedLookup = dns.promises.lookup as Mock;

const makeAxiosError = (status: number): AxiosError => {
  const err = new Error(
    `Request failed with status code ${status}`
  ) as AxiosError;
  err.isAxiosError = true;
  err.response = {
    status,
    statusText: '',
    headers: {},
    config: {} as never,
    data: null,
  };
  return err;
};

describe('downloadMediaOrSkip', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockImplementation(async () => [
      { address: '13.224.0.1', family: 4 },
    ]);
  });

  test('returns axios response data on success', async () => {
    const data = Buffer.from('fake bytes');
    mockedAxios.get.mockResolvedValueOnce({ data });

    const result = await downloadMediaOrSkip(
      'https://example.test/asset.png',
      LIMITS
    );

    expect(result).toBe(data);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://example.test/asset.png',
      expect.objectContaining({
        responseType: 'arraybuffer',
        lookup: expect.any(Function),
        signal: expect.any(AbortSignal),
      })
    );
  });

  test('sets no timeout for a caller that passes no idle timeout', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: Buffer.from('bytes') });

    await downloadMediaOrSkip('https://example.test/asset.png', LIMITS);

    expect(mockedAxios.get.mock.calls[0][1]).not.toHaveProperty('timeout');
  });

  test('passes the idle timeout to axios as its timeout', async () => {
    mockedAxios.get.mockResolvedValueOnce({ data: Buffer.from('bytes') });

    await downloadMediaOrSkip('https://example.test/asset.png', {
      ...LIMITS,
      idleTimeoutMs: 250,
    });

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://example.test/asset.png',
      expect.objectContaining({ timeout: 250 })
    );
  });

  test('returns null without warning on 403 so the caller owns the drop signal', async () => {
    mockedAxios.get.mockRejectedValueOnce(makeAxiosError(403));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await downloadMediaOrSkip(
      'https://example.test/expired.png',
      LIMITS
    );

    expect(result).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test('returns null without warning on 404 so the caller owns the drop signal', async () => {
    mockedAxios.get.mockRejectedValueOnce(makeAxiosError(404));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await downloadMediaOrSkip(
      'https://example.test/missing.png',
      LIMITS
    );

    expect(result).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  test('asks axios to stop at the byte limit and reports an oversize body as too large', async () => {
    const tooBig = new Error(
      'maxContentLength size of 10 exceeded'
    ) as AxiosError;
    tooBig.isAxiosError = true;
    mockedAxios.get.mockRejectedValueOnce(tooBig);

    const error = await downloadMediaOrSkip(
      'https://example.test/v.mp4',
      LIMITS
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RemoteMediaTooLargeError);
    expect((error as RemoteMediaTooLargeError).limitBytes).toBe(10);
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'https://example.test/v.mp4',
      expect.objectContaining({ maxContentLength: 10, maxBodyLength: 10 })
    );
  });

  test('rethrows non-4xx axios errors', async () => {
    mockedAxios.get.mockRejectedValueOnce(makeAxiosError(500));

    await expect(
      downloadMediaOrSkip('https://example.test/broken.png', LIMITS)
    ).rejects.toThrow('Request failed with status code 500');
  });

  test('rethrows non-axios errors', async () => {
    mockedAxios.get.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(
      downloadMediaOrSkip('https://example.test/broken.png', LIMITS)
    ).rejects.toThrow('socket hang up');
  });

  test('decodes a base64 data URI without fetching', async () => {
    const payload = Buffer.from('hello').toString('base64');
    const result = await downloadMediaOrSkip(
      `data:image/png;base64,${payload}`,
      LIMITS
    );
    expect(result).toEqual(Buffer.from('hello'));
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  test('rejects a data URI whose decoded bytes exceed maxBytes', async () => {
    const payload = Buffer.from('eleven byte').toString('base64');

    await expect(
      downloadMediaOrSkip(`data:image/png;base64,${payload}`, LIMITS)
    ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  test('returns null for a data URI with no comma', async () => {
    const result = await downloadMediaOrSkip('data:image/png;base64', LIMITS);
    expect(result).toBeNull();
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });
});
