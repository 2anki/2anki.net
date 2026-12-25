import { vi } from 'vitest';
import type express from 'express';
import { AxiosError, type AxiosRequestConfig } from 'axios';

const savedRows = vi.hoisted(() => [] as { table: string; rows: unknown }[]);

vi.mock('../../../services/observability/instrumentedAxios');

vi.mock('../../../data_layer', () => ({
  getDatabase: () => (table: string) => ({
    insert: async (rows: unknown) => {
      savedRows.push({ table, rows });
    },
  }),
}));

import instrumentedAxios from '../../../services/observability/instrumentedAxios';
import { handleDropbox } from './handleDropbox';
import {
  FREE_USER_MAX_UPLOAD_SIZE,
  PAYING_MAX_UPLOAD_SIZE,
} from '../../../lib/misc/getUploadLimits';
import { REQUEST_TIMEOUT_MS } from '../../../lib/httpServerTimeouts';

const mockedAxios = vi.mocked(instrumentedAxios);

const pickedSlides = {
  bytes: 4096,
  icon: '',
  id: 'id:lecture-slides',
  isDir: false,
  link: 'https://dl.dropboxusercontent.com/s/lecture.pptx',
  linkType: 'direct',
  name: 'lecture.pptx',
};

describe('handleDropbox', () => {
  const slideBytes = Buffer.from('PK\x03\x04 lecture slides');

  async function pickSlides() {
    mockedAxios.get.mockResolvedValue({ data: slideBytes } as never);
    const req = {
      body: { files: JSON.stringify([pickedSlides]) },
    } as unknown as express.Request;
    const res = {
      locals: { owner: 42, subscriber: true },
    } as unknown as express.Response;
    const handleUpload = vi.fn();

    await handleDropbox(req, res, handleUpload);
    return { req, res, handleUpload };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    savedRows.length = 0;
  });

  it('hands a PowerPoint picked in Dropbox to the upload path with its name and bytes', async () => {
    const { req, res, handleUpload } = await pickSlides();

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'dropbox',
      pickedSlides.link,
      expect.objectContaining({ responseType: 'arraybuffer' })
    );
    expect(handleUpload).toHaveBeenCalledWith(req, res);
    expect((req as unknown as { files: unknown[] }).files).toEqual([
      {
        originalname: 'lecture.pptx',
        size: slideBytes.length,
        buffer: slideBytes,
      },
    ]);
  });

  it('records the picked PowerPoint for its owner by name and link', async () => {
    await pickSlides();

    expect(savedRows).toMatchObject([
      {
        table: 'dropbox_uploads',
        rows: [{ owner: 42, name: 'lecture.pptx', link: pickedSlides.link }],
      },
    ]);
  });
});

function dropboxServesBodiesOf(lengths: number[]) {
  const queue = [...lengths];
  mockedAxios.get.mockImplementation((async (
    _service: string,
    _url: string,
    config?: AxiosRequestConfig
  ) => {
    const length = queue.shift() ?? 0;
    const cap = config?.maxContentLength ?? -1;
    if (cap > -1 && length > cap) {
      throw new AxiosError(
        `maxContentLength size of ${cap} exceeded`,
        AxiosError.ERR_BAD_RESPONSE
      );
    }
    return { data: Buffer.alloc(length) };
  }) as never);
}

function dropboxIgnoresTheCapAndServes(length: number) {
  mockedAxios.get.mockResolvedValue({ data: Buffer.alloc(length) } as never);
}

async function importDropbox(
  files: object[],
  locals: Record<string, unknown> = { owner: 42 }
) {
  const req = {
    body: { files: JSON.stringify(files) },
  } as unknown as express.Request;
  const res = {
    locals,
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    redirect: vi.fn(),
  };
  const handleUpload = vi.fn();

  await handleDropbox(req, res as unknown as express.Response, handleUpload);
  return { req, res, handleUpload };
}

function configOfCall(index: number): AxiosRequestConfig {
  return mockedAxios.get.mock.calls[index][2] as AxiosRequestConfig;
}

describe('handleDropbox — size cap on the bytes Dropbox actually sends', () => {
  const overFreeCap = FREE_USER_MAX_UPLOAD_SIZE + 1;
  const refusal = {
    code: 'too_large',
    message:
      'Upload failed — the file is over your plan’s size limit. Try splitting it.',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    savedRows.length = 0;
  });

  it.each([['0', 0]])(
    'refuses an over-cap body when the declared size is %s',
    async (_label, bytes) => {
      dropboxServesBodiesOf([overFreeCap]);

      const { res, handleUpload } = await importDropbox([
        { ...pickedSlides, bytes },
      ]);

      expect(res.status).toHaveBeenCalledWith(413);
      expect(res.json).toHaveBeenCalledWith(refusal);
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it('refuses an over-cap body even when the HTTP edge ignores maxContentLength', async () => {
    dropboxIgnoresTheCapAndServes(overFreeCap);

    const { res, handleUpload } = await importDropbox([
      { ...pickedSlides, bytes: 0 },
    ]);

    expect(res.status).toHaveBeenCalledWith(413);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('refuses several files that are each under the cap but together over it', async () => {
    const sixtyMb = 60 * 1024 * 1024;
    dropboxIgnoresTheCapAndServes(sixtyMb);

    const { res, handleUpload } = await importDropbox([
      { ...pickedSlides, id: 'first', bytes: 0 },
      { ...pickedSlides, id: 'second', bytes: 0 },
    ]);

    expect(configOfCall(1).maxContentLength).toBe(
      FREE_USER_MAX_UPLOAD_SIZE - sixtyMb
    );
    expect(res.status).toHaveBeenCalledWith(413);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('downloads one file at a time so N files cannot multiply the memory', async () => {
    let inFlight = 0;
    let mostInFlight = 0;
    mockedAxios.get.mockImplementation((async () => {
      inFlight += 1;
      mostInFlight = Math.max(mostInFlight, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      return { data: Buffer.from('small') };
    }) as never);

    const { handleUpload } = await importDropbox([
      { ...pickedSlides, id: 'a' },
      { ...pickedSlides, id: 'b' },
      { ...pickedSlides, id: 'c' },
    ]);

    expect(mockedAxios.get).toHaveBeenCalledTimes(3);
    expect(mostInFlight).toBe(1);
    expect(handleUpload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a signed-in free caller', { owner: 42 }, FREE_USER_MAX_UPLOAD_SIZE],
    [
      'a subscriber or pass holder',
      { owner: 42, subscriber: true },
      PAYING_MAX_UPLOAD_SIZE,
    ],
    ['a lifetime patron', { owner: 42, patreon: true }, PAYING_MAX_UPLOAD_SIZE],
  ])('asks Dropbox for at most the cap of %s', async (_label, locals, cap) => {
    dropboxServesBodiesOf([1024]);

    const { handleUpload } = await importDropbox([pickedSlides], locals);

    expect(configOfCall(0)).toMatchObject({
      maxContentLength: cap,
      maxBodyLength: cap,
    });
    expect(handleUpload).toHaveBeenCalledTimes(1);
  });

  it('keeps sending a free caller who declares an over-cap total to the limit page', async () => {
    const { res } = await importDropbox(
      [{ ...pickedSlides, bytes: overFreeCap }],
      {}
    );

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('gives up on a download that outlives the upload request timeout', async () => {
    vi.useFakeTimers();
    mockedAxios.get.mockImplementation(
      ((_service: string, _url: string, config?: AxiosRequestConfig) =>
        new Promise((_resolve, reject) => {
          config?.signal?.addEventListener?.('abort', () =>
            reject(new Error('canceled'))
          );
        })) as never
    );

    const pending = importDropbox([pickedSlides]);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const { res, handleUpload } = await pending;

    expect(res.status).toHaveBeenCalledWith(400);
    expect(handleUpload).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('handleDropbox — a files field that is not a list of picks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedRows.length = 0;
  });

  it.each([
    ['malformed JSON', '[{"name":'],
    ['an object', '{"name":"lecture.pptx"}'],
    ['a list holding null', '[null]'],
    ['a list holding a string', '["lecture.pptx"]'],
    ['a list holding a nested list', '[[]]'],
    ['an own __proto__ key', '{"__proto__":[{"name":"lecture.pptx"}]}'],
    [
      'a pick whose bytes is a string',
      '[{"name":"a.pptx","link":"https://x","bytes":"9"}]',
    ],
    ['a pick with no link', '[{"name":"a.pptx","bytes":9}]'],
    ['a pick with no bytes', '[{"name":"a.pptx","link":"https://x"}]'],
    [
      'a pick whose name is a number',
      '[{"name":7,"link":"https://x","bytes":9}]',
    ],
    [
      'a pick whose bytes is not finite',
      '[{"name":"a.pptx","link":"https://x","bytes":1e999}]',
    ],
    [
      'a pick whose bytes is negative',
      '[{"name":"a.pptx","link":"https://x","bytes":-1}]',
    ],
    [
      'a pick whose bytes is NaN, which JSON sends as null',
      JSON.stringify([
        { name: 'a.pptx', link: 'https://x', bytes: Number.NaN },
      ]),
    ],
    [
      'a pick whose bytes is not a whole number',
      '[{"name":"a.pptx","link":"https://x","bytes":1.5}]',
    ],
    [
      'a pick whose bytes is absurdly large',
      '[{"name":"a.pptx","link":"https://x","bytes":1e300}]',
    ],
  ])(
    'answers %s with the no-files 400 and fetches nothing',
    async (_label, files) => {
      const req = { body: { files } } as unknown as express.Request;
      const res = {
        locals: { owner: 42 },
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };
      const handleUpload = vi.fn();

      await handleDropbox(
        req,
        res as unknown as express.Response,
        handleUpload
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'No dropbox files selected, one is required.',
      });
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(savedRows).toEqual([]);
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );
});
