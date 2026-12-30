import { vi, type MockedFunction } from 'vitest';
import { GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';

import StorageHandler, { StorageReadAbortedError } from './StorageHandler';

const mockSend = vi.hoisted(() => vi.fn());

vi.mock('@aws-sdk/client-s3', async () => {
  const actual =
    await vi.importActual<typeof import('@aws-sdk/client-s3')>(
      '@aws-sdk/client-s3'
    );
  return {
    ...actual,
    S3Client: vi.fn().mockImplementation(function () {
      return { send: mockSend };
    }),
  };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: vi.fn().mockResolvedValue('https://presigned-url'),
}));

describe('StorageHandler.getFileContents', () => {
  beforeEach(() => {
    mockSend.mockReset();
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
  });

  it('drains the SDK v3 Body stream into a Buffer', async () => {
    const content = Buffer.from('hello from s3');
    mockSend.mockResolvedValueOnce({
      Body: {
        transformToByteArray: vi
          .fn()
          .mockResolvedValue(new Uint8Array(content)),
      },
    });

    const handler = new StorageHandler();
    const result = await handler.getFileContents('some/key.apkg');

    expect(result.Body).toBeInstanceOf(Buffer);
    expect(result.Body?.toString()).toBe('hello from s3');
  });

  it('returns undefined Body when the SDK response has no Body', async () => {
    mockSend.mockResolvedValueOnce({ Body: null });

    const handler = new StorageHandler();
    const result = await handler.getFileContents('some/key.apkg');

    expect(result.Body).toBeUndefined();
  });

  it('passes the abort signal to the request', async () => {
    mockSend.mockResolvedValueOnce({
      Body: {
        transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array([1])),
      },
    });
    const limit = new AbortController();

    await new StorageHandler().getFileContents('some/key.apkg', limit.signal);

    expect(mockSend).toHaveBeenCalledWith(expect.any(GetObjectCommand), {
      abortSignal: limit.signal,
    });
  });

  it('stops reading a body that stalls once the signal aborts, and destroys it', async () => {
    const destroy = vi.fn();
    mockSend.mockResolvedValueOnce({
      Body: {
        transformToByteArray: () => new Promise<Uint8Array>(() => {}),
        destroy,
      },
    });
    const limit = new AbortController();

    const read = new StorageHandler().getFileContents(
      'some/key.apkg',
      limit.signal
    );
    await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    limit.abort();

    await expect(read).rejects.toBeInstanceOf(StorageReadAbortedError);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('does not start reading the body when the signal aborted while the headers arrived', async () => {
    const limit = new AbortController();
    const transformToByteArray = vi.fn();
    const destroy = vi.fn();
    mockSend.mockImplementationOnce(async () => {
      limit.abort();
      return { Body: { transformToByteArray, destroy } };
    });

    await expect(
      new StorageHandler().getFileContents('some/key.apkg', limit.signal)
    ).rejects.toBeInstanceOf(StorageReadAbortedError);
    expect(transformToByteArray).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('StorageHandler.getFileStream', () => {
  beforeEach(() => {
    mockSend.mockReset();
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
  });

  it('hands back the SDK Body as a stream with its content length, without draining it', async () => {
    const body = Readable.from([Buffer.from('hello '), Buffer.from('from s3')]);
    mockSend.mockResolvedValueOnce({ Body: body, ContentLength: 13 });

    const handler = new StorageHandler();
    const result = await handler.getFileStream('some/key.apkg');

    expect(result?.body).toBe(body);
    expect(result?.contentLength).toBe(13);
    expect(body.readableEnded).toBe(false);
  });

  it('passes the abort signal to the request', async () => {
    mockSend.mockResolvedValueOnce({ Body: Readable.from([]) });
    const limit = new AbortController();

    await new StorageHandler().getFileStream('some/key.apkg', limit.signal);

    expect(mockSend).toHaveBeenCalledWith(expect.any(GetObjectCommand), {
      abortSignal: limit.signal,
    });
  });

  it('returns undefined when the SDK response has no Body', async () => {
    mockSend.mockResolvedValueOnce({ Body: null });

    const handler = new StorageHandler();
    const result = await handler.getFileStream('some/key.apkg');

    expect(result).toBeUndefined();
  });

  it('returns undefined when the Body is not a Node stream', async () => {
    mockSend.mockResolvedValueOnce({
      Body: { transformToByteArray: vi.fn() },
    });

    const handler = new StorageHandler();
    const result = await handler.getFileStream('some/key.apkg');

    expect(result).toBeUndefined();
  });
});

describe('StorageHandler.getObjectSize', () => {
  beforeEach(() => {
    mockSend.mockReset();
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
  });

  it('reads the stored size from a HEAD request, never a GET', async () => {
    mockSend.mockResolvedValueOnce({ ContentLength: 4096 });

    const handler = new StorageHandler();
    const size = await handler.getObjectSize('some/key.apkg');

    expect(size).toBe(4096);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const command = mockSend.mock.calls[0][0];
    expect(command).toBeInstanceOf(HeadObjectCommand);
    expect(command.input).toEqual({
      Bucket: 'test-bucket',
      Key: 'some/key.apkg',
    });
  });

  it('passes the abort signal to the request', async () => {
    mockSend.mockResolvedValueOnce({ ContentLength: 1 });
    const limit = new AbortController();

    await new StorageHandler().getObjectSize('some/key.apkg', limit.signal);

    expect(mockSend).toHaveBeenCalledWith(expect.any(HeadObjectCommand), {
      abortSignal: limit.signal,
    });
  });

  it('returns undefined when the storage layer reports no size', async () => {
    mockSend.mockResolvedValueOnce({});

    const handler = new StorageHandler();

    expect(await handler.getObjectSize('some/key.apkg')).toBeUndefined();
  });
});

describe('StorageHandler.getPresignedUrl', () => {
  const signedUrlMock = getSignedUrl as MockedFunction<typeof getSignedUrl>;

  beforeEach(() => {
    signedUrlMock.mockClear();
    process.env.SPACES_DEFAULT_BUCKET_NAME = 'test-bucket';
    process.env.SPACES_ENDPOINT = 'https://test.spaces.example.com';
  });

  function lastCall() {
    const { calls } = signedUrlMock.mock;
    return calls[calls.length - 1];
  }

  function lastCommandInput(): GetObjectCommand['input'] {
    const command = lastCall()[1] as GetObjectCommand;
    return command.input;
  }

  it('sets a download disposition and octet-stream type when a filename is given', async () => {
    const handler = new StorageHandler();
    await handler.getPresignedUrl(
      'owner-1-deck.apkg',
      300,
      'Biochemistry.apkg'
    );

    const input = lastCommandInput();
    expect(input.ResponseContentDisposition).toBe(
      'attachment; filename="Biochemistry.apkg"; ' +
        "filename*=UTF-8''Biochemistry.apkg"
    );
    expect(input.ResponseContentType).toBe('application/octet-stream');
    expect(lastCall()[2]).toEqual({ expiresIn: 300 });
  });

  it('omits the disposition and type headers when no filename is given', async () => {
    const handler = new StorageHandler();
    await handler.getPresignedUrl('owner-1-deck.apkg');

    const input = lastCommandInput();
    expect(input.ResponseContentDisposition).toBeUndefined();
    expect(input.ResponseContentType).toBeUndefined();
    expect(lastCall()[2]).toEqual({ expiresIn: 3600 });
  });
});
