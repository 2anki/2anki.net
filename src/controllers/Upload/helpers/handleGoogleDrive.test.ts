import { vi, type Mocked } from 'vitest';
import type express from 'express';
import { AxiosError, type AxiosRequestConfig } from 'axios';

vi.mock('../../../services/observability/instrumentedAxios');

vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../data_layer/GoogleDriveRepository', () => ({
  GoogleDriveRepository: vi.fn().mockImplementation(function () {
    return {
      saveFiles: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('../../../lib/User/getOwner', () => ({
  getOwner: vi.fn().mockReturnValue(null),
}));

vi.mock('../../../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { findActiveStripeSubscriptions: vi.fn() },
}));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../data_layer/UsersRepository');
vi.mock('../../../services/UsersService');

import instrumentedAxios from '../../../services/observability/instrumentedAxios';
import { handleGoogleDrive } from './handleGoogleDrive';
import {
  FREE_USER_MAX_UPLOAD_SIZE,
  PAYING_MAX_UPLOAD_SIZE,
} from '../../../lib/misc/getUploadLimits';
import { REQUEST_TIMEOUT_MS } from '../../../lib/httpServerTimeouts';
import { getOwner } from '../../../lib/User/getOwner';
import { GoogleDriveRepository } from '../../../data_layer/GoogleDriveRepository';

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

function makeReq(
  files: object[],
  googleDriveAuth: string | undefined = 'valid-token'
): express.Request {
  return {
    body: {
      files: JSON.stringify(files),
      googleDriveAuth,
    },
  } as unknown as express.Request;
}

interface FakeRes {
  statusCode: number;
  sentBody: string;
  jsonBody: unknown;
  redirectedTo: string | null;
  status: (code: number) => FakeRes;
  send: (body: string) => FakeRes;
  json: (body: unknown) => FakeRes;
  redirect: (url: string) => FakeRes;
  locals: Record<string, unknown>;
}

function makeRes(locals: Record<string, unknown> = {}): FakeRes {
  const res: FakeRes = {
    statusCode: 200,
    sentBody: '',
    jsonBody: null,
    redirectedTo: null,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    send(body: string) {
      res.sentBody = body;
      return res;
    },
    json(body: unknown) {
      res.jsonBody = body;
      return res;
    },
    redirect(url: string) {
      res.redirectedTo = url;
      return res;
    },
    locals,
  };
  return res;
}

const basePdfFile = {
  id: 'pdf-file-id',
  name: 'lecture.pdf',
  mimeType: 'application/pdf',
  iconUrl: '',
  url: '',
  sizeBytes: 1024,
  embedUrl: '',
  description: '',
  driveSuccess: true,
  isShared: false,
  lastEditedUtc: 0,
  serviceId: '',
  type: 'document',
};

const baseDocFile = {
  ...basePdfFile,
  id: 'doc-file-id',
  name: 'lecture notes',
  mimeType: 'application/vnd.google-apps.document',
};

const baseSheetFile = {
  ...basePdfFile,
  id: 'sheet-file-id',
  name: 'vocab list',
  mimeType: 'application/vnd.google-apps.spreadsheet',
};

const baseSlidesFile = {
  ...basePdfFile,
  id: 'slides-file-id',
  name: 'bio lecture',
  mimeType: 'application/vnd.google-apps.presentation',
};

describe('handleGoogleDrive — native Google Apps mime types', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedAxios.get.mockResolvedValue({
      data: Buffer.from('fake content'),
    } as never);
  });

  it('uses alt=media download URL for binary files (PDF)', async () => {
    const req = makeReq([basePdfFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      expect.stringContaining('?alt=media'),
      expect.anything()
    );
    expect(handleUpload).toHaveBeenCalled();
    const reqFiles = (req as unknown as { files: { originalname: string }[] })
      .files;
    expect(reqFiles[0].originalname).toBe('lecture.pdf');
  });

  it('downloads a file whose mimeType names an Object prototype key as a plain file', async () => {
    const req = makeReq([{ ...basePdfFile, mimeType: 'constructor' }]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      'https://www.googleapis.com/drive/v3/files/pdf-file-id?alt=media',
      expect.anything()
    );
    const reqFiles = (req as unknown as { files: { originalname: string }[] })
      .files;
    expect(reqFiles[0].originalname).toBe('lecture.pdf');
  });

  it('uses export URL for Google Docs and sets .docx extension', async () => {
    const req = makeReq([baseDocFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      expect.stringContaining(
        '/export?mimeType=application%2Fvnd.openxmlformats-officedocument.wordprocessingml.document'
      ),
      expect.anything()
    );
    const reqFiles = (req as unknown as { files: { originalname: string }[] })
      .files;
    expect(reqFiles[0].originalname).toMatch(/\.docx$/);
  });

  it('uses export URL for Google Sheets and sets .csv extension', async () => {
    const req = makeReq([baseSheetFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      expect.stringContaining('/export?mimeType=text%2Fcsv'),
      expect.anything()
    );
    const reqFiles = (req as unknown as { files: { originalname: string }[] })
      .files;
    expect(reqFiles[0].originalname).toMatch(/\.csv$/);
  });

  it('uses export URL for Google Slides and sets .pptx extension', async () => {
    const req = makeReq([baseSlidesFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      expect.stringContaining(
        '/export?mimeType=application%2Fvnd.openxmlformats-officedocument.presentationml.presentation'
      ),
      expect.anything()
    );
    const reqFiles = (req as unknown as { files: { originalname: string }[] })
      .files;
    expect(reqFiles[0].originalname).toMatch(/\.pptx$/);
  });

  it('derives size from the downloaded buffer, not the picker-reported sizeBytes', async () => {
    const zeroSizeDoc = { ...baseDocFile, sizeBytes: 0 };
    const req = makeReq([zeroSizeDoc]);
    const res = makeRes();
    const handleUpload = vi.fn();
    mockedAxios.get.mockResolvedValue({
      data: Buffer.from('<html><body><h1>hello</h1></body></html>'),
    } as never);
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    const reqFiles = (
      req as unknown as {
        files: { size: number; buffer: Buffer }[];
      }
    ).files;
    expect(reqFiles[0].size).toBeGreaterThan(0);
    expect(Buffer.isBuffer(reqFiles[0].buffer)).toBe(true);
    expect(handleUpload).toHaveBeenCalled();
  });

  it('requests arraybuffer responseType so bodies are not coerced to strings', async () => {
    const req = makeReq([baseDocFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      expect.any(String),
      expect.objectContaining({ responseType: 'arraybuffer' })
    );
  });

  it('hands a signed-out import with an expired cookie to the same upload path as a file', async () => {
    const req = makeReq([basePdfFile]);
    (req as unknown as { cookies: Record<string, string> }).cookies = {
      token: 'expired-session',
      anon_id: 'drive-anon',
    };
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(handleUpload).toHaveBeenCalledWith(req, res);
    expect(res.locals).toEqual({});
  });

  it('returns 400 and does not call handleUpload when googleDriveAuth is missing', async () => {
    const req = makeReq([basePdfFile], undefined);
    (req.body as Record<string, unknown>).googleDriveAuth = undefined;
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    expect(res.statusCode).toBe(400);
    expect(handleUpload).not.toHaveBeenCalled();
  });
});

const MULTER_TOO_LARGE_BODY = {
  code: 'too_large',
  message:
    'Upload failed — the file is over your plan’s size limit. Try splitting it.',
};

function driveServesBodiesOf(lengths: number[]) {
  const remaining = [...lengths];
  mockedAxios.get.mockImplementation((async (
    _service: string,
    _url: string,
    config?: AxiosRequestConfig
  ) => {
    const length = remaining.shift() ?? 0;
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

function driveIgnoresTheCapAndServes(length: number) {
  mockedAxios.get.mockResolvedValue({ data: Buffer.alloc(length) } as never);
}

async function importDrive(files: object[], locals: Record<string, unknown>) {
  const req = makeReq(files);
  const res = makeRes(locals);
  const handleUpload = vi.fn();
  await handleGoogleDrive(
    req,
    res as unknown as express.Response,
    handleUpload
  );
  return { req, res, handleUpload };
}

function configOfCall(index: number): AxiosRequestConfig {
  return mockedAxios.get.mock.calls[index][2] as AxiosRequestConfig;
}

describe('handleGoogleDrive — size cap on the bytes Google actually sends', () => {
  const overFreeCap = FREE_USER_MAX_UPLOAD_SIZE + 1;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('refuses a file declared as 0 bytes whose real body is over the cap', async () => {
    driveServesBodiesOf([overFreeCap]);
    const { res, handleUpload } = await importDrive(
      [{ ...basePdfFile, sizeBytes: 0 }],
      {}
    );
    expect(res.statusCode).toBe(413);
    expect(res.jsonBody).toEqual(MULTER_TOO_LARGE_BODY);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('refuses an over-cap body when the declared size is missing', async () => {
    driveServesBodiesOf([overFreeCap]);
    const { res, handleUpload } = await importDrive(
      [{ ...basePdfFile, sizeBytes: undefined }],
      {}
    );
    expect(res.statusCode).toBe(413);
    expect(res.jsonBody).toEqual(MULTER_TOO_LARGE_BODY);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it.each([
    ['null, as JSON sends NaN', null],
    ['not a number', 'lots'],
  ])(
    'refuses a pick before downloading when the declared size is %s',
    async (_label, sizeBytes) => {
      driveServesBodiesOf([overFreeCap]);
      const { res, handleUpload } = await importDrive(
        [{ ...basePdfFile, sizeBytes }],
        {}
      );
      expect(res.statusCode).toBe(400);
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it('asks Google for at most the free cap for a free caller', async () => {
    driveServesBodiesOf([1024]);
    await importDrive([basePdfFile], {});
    expect(configOfCall(0)).toMatchObject({
      maxContentLength: FREE_USER_MAX_UPLOAD_SIZE,
      maxBodyLength: FREE_USER_MAX_UPLOAD_SIZE,
    });
  });

  it('refuses an over-cap body even when the HTTP edge ignores maxContentLength', async () => {
    driveIgnoresTheCapAndServes(overFreeCap);
    const { res, handleUpload } = await importDrive(
      [{ ...basePdfFile, sizeBytes: 0 }],
      {}
    );
    expect(res.statusCode).toBe(413);
    expect(res.jsonBody).toEqual(MULTER_TOO_LARGE_BODY);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('refuses several files that are each under the cap but together over it', async () => {
    const sixtyMb = 60 * 1024 * 1024;
    driveServesBodiesOf([sixtyMb, sixtyMb]);
    const { res, handleUpload } = await importDrive(
      [
        { ...basePdfFile, id: 'first', sizeBytes: 0 },
        { ...basePdfFile, id: 'second', sizeBytes: 0 },
      ],
      {}
    );
    expect(configOfCall(1).maxContentLength).toBe(
      FREE_USER_MAX_UPLOAD_SIZE - sixtyMb
    );
    expect(res.statusCode).toBe(413);
    expect(res.jsonBody).toEqual(MULTER_TOO_LARGE_BODY);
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
    const { handleUpload } = await importDrive(
      [
        { ...basePdfFile, id: 'a' },
        { ...basePdfFile, id: 'b' },
        { ...basePdfFile, id: 'c' },
      ],
      {}
    );
    expect(mockedAxios.get).toHaveBeenCalledTimes(3);
    expect(mostInFlight).toBe(1);
    expect(handleUpload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a subscriber or pass holder', { subscriber: true }],
    ['a lifetime patron', { patreon: true }],
  ])(
    'gives %s the paying cap on the same over-free-cap body',
    async (_label, locals) => {
      driveServesBodiesOf([overFreeCap]);
      const { req, handleUpload } = await importDrive(
        [{ ...basePdfFile, sizeBytes: 0 }],
        locals
      );
      expect(configOfCall(0)).toMatchObject({
        maxContentLength: PAYING_MAX_UPLOAD_SIZE,
        maxBodyLength: PAYING_MAX_UPLOAD_SIZE,
      });
      expect(handleUpload).toHaveBeenCalledTimes(1);
      const reqFiles = (req as unknown as { files: { size: number }[] }).files;
      expect(reqFiles[0].size).toBe(overFreeCap);
    }
  );

  it('hands an honest file under the cap to the upload path with its bytes', async () => {
    driveServesBodiesOf([2048]);
    const { req, res, handleUpload } = await importDrive([basePdfFile], {});
    expect(handleUpload).toHaveBeenCalledWith(req, res);
    const reqFiles = (
      req as unknown as {
        files: { originalname: string; size: number; buffer: Buffer }[];
      }
    ).files;
    expect(reqFiles).toEqual([
      { originalname: 'lecture.pdf', size: 2048, buffer: Buffer.alloc(2048) },
    ]);
  });

  it('refuses a signed-in free caller the same way once their picks are saved', async () => {
    vi.mocked(getOwner).mockReturnValueOnce(42);
    driveServesBodiesOf([overFreeCap]);
    const { res, handleUpload } = await importDrive(
      [{ ...basePdfFile, sizeBytes: 0 }],
      {}
    );
    const savedRepo = vi.mocked(GoogleDriveRepository).mock.results[0]
      .value as { saveFiles: ReturnType<typeof vi.fn> };
    expect(savedRepo.saveFiles).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'pdf-file-id' })],
      42
    );
    expect(res.statusCode).toBe(413);
    expect(res.jsonBody).toEqual(MULTER_TOO_LARGE_BODY);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('keeps sending a free caller who declares an over-cap total to the limit page', async () => {
    driveServesBodiesOf([1024]);
    const { res, handleUpload } = await importDrive(
      [{ ...basePdfFile, sizeBytes: overFreeCap }],
      {}
    );
    expect(res.redirectedTo).toBe('/limit?kind=file_size');
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('gives up on a download that outlives the upload request timeout', async () => {
    vi.useFakeTimers();
    mockedAxios.get.mockImplementation(
      ((_service: string, _url: string, config?: AxiosRequestConfig) =>
        new Promise((_resolve, reject) => {
          config?.signal?.addEventListener?.('abort', () =>
            reject(new AxiosError('canceled', AxiosError.ERR_CANCELED))
          );
        })) as never
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const req = makeReq([basePdfFile]);
    const res = makeRes();
    const handleUpload = vi.fn();
    const pending = handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(res.statusCode).toBe(200);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    errorSpy.mockRestore();
    vi.useRealTimers();
    expect(res.statusCode).toBe(400);
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it('keeps every download on the pinned google_drive service and Drive host', async () => {
    driveServesBodiesOf([10, 10]);
    await importDrive([basePdfFile, baseDocFile], {});
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    for (const [service, url, config] of mockedAxios.get.mock.calls) {
      expect(service).toBe('google_drive');
      expect(new URL(url).origin).toBe('https://www.googleapis.com');
      expect(
        Object.keys(config as AxiosRequestConfig).sort((a, b) =>
          a.localeCompare(b)
        )
      ).toEqual([
        'headers',
        'maxBodyLength',
        'maxContentLength',
        'responseType',
        'signal',
      ]);
    }
  });
});

describe('handleGoogleDrive — a files field that is not a list of picks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['malformed JSON', '[{"name":'],
    ['an object', '{"name":"lecture.pdf"}'],
    ['a list holding null', '[null]'],
    ['a list holding a number', '[7]'],
    ['a list holding a nested list', '[[]]'],
    ['an own __proto__ key', '{"__proto__":[{"name":"lecture.pdf"}]}'],
    [
      'a pick with no id',
      '[{"name":"lecture.pdf","mimeType":"application/pdf"}]',
    ],
    [
      'a pick whose mimeType is a number',
      '[{"id":"f","name":"lecture.pdf","mimeType":7}]',
    ],
    [
      'a pick whose name is null',
      '[{"id":"f","name":null,"mimeType":"application/pdf"}]',
    ],
  ])(
    'answers %s with the no-files 400 and fetches nothing',
    async (_label, files) => {
      const req = {
        body: { files, googleDriveAuth: 'valid-token' },
      } as unknown as express.Request;
      const res = makeRes();
      const handleUpload = vi.fn();

      await handleGoogleDrive(
        req,
        res as unknown as express.Response,
        handleUpload
      );

      expect(res.statusCode).toBe(400);
      expect(res.sentBody).toBe(
        'No Google Drive files selected, one is required.'
      );
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );
});

describe('handleGoogleDrive — the picked file id and size', () => {
  const realDriveId = '1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT_uV-wXyZ';

  beforeEach(() => {
    vi.clearAllMocks();
    mockedAxios.get.mockResolvedValue({
      data: Buffer.from('fake content'),
    } as never);
  });

  async function importPicks(picks: object[]) {
    const req = makeReq(picks);
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    return { res, handleUpload };
  }

  it('downloads a real Drive id from exactly the files/<id> media URL', async () => {
    const { handleUpload } = await importPicks([
      { ...basePdfFile, id: realDriveId },
    ]);

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      `https://www.googleapis.com/drive/v3/files/${realDriveId}?alt=media`,
      expect.anything()
    );
    expect(handleUpload).toHaveBeenCalled();
  });

  it('exports a real Drive id from exactly the files/<id>/export URL', async () => {
    const { handleUpload } = await importPicks([
      { ...baseDocFile, id: realDriveId, sizeBytes: 0 },
    ]);

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      `https://www.googleapis.com/drive/v3/files/${realDriveId}/export?mimeType=` +
        encodeURIComponent(
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ),
      expect.anything()
    );
    expect(handleUpload).toHaveBeenCalled();
  });

  it.each([
    ['a parent path segment', '../about'],
    ['a slash', 'abc/permissions'],
    ['a query', 'abc?alt=json'],
    ['a fragment', 'abc#x'],
    ['an encoded dot', '%2e%2e'],
    ['a space', 'abc def'],
    ['a non-ASCII letter', 'abcé'],
    ['an empty string', ''],
  ])(
    'answers an id holding %s with the no-files 400 and fetches nothing',
    async (_label, id) => {
      const { res, handleUpload } = await importPicks([{ ...basePdfFile, id }]);

      expect(res.statusCode).toBe(400);
      expect(res.sentBody).toBe(
        'No Google Drive files selected, one is required.'
      );
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['negative', -1],
    ['NaN, which JSON sends as null', Number.NaN],
    ['not a whole number', 1.5],
    ['absurdly large', 1e300],
  ])(
    'answers a sizeBytes that is %s with the no-files 400 and fetches nothing',
    async (_label, sizeBytes) => {
      const { res, handleUpload } = await importPicks([
        { ...basePdfFile, sizeBytes },
      ]);

      expect(res.statusCode).toBe(400);
      expect(res.sentBody).toBe(
        'No Google Drive files selected, one is required.'
      );
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['with no size', undefined],
    ['with size 0', 0],
  ])(
    'exports a native Google Doc picked %s and hands it to the upload path',
    async (_label, sizeBytes) => {
      const { res, handleUpload } = await importPicks([
        { ...baseDocFile, id: realDriveId, sizeBytes },
      ]);

      expect(res.statusCode).toBe(200);
      expect(mockedAxios.get).toHaveBeenCalledWith(
        'google_drive',
        `https://www.googleapis.com/drive/v3/files/${realDriveId}/export?mimeType=` +
          encodeURIComponent(
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          ),
        expect.anything()
      );
      expect(handleUpload).toHaveBeenCalled();
    }
  );

  it('refuses the whole request when one of several picks has a crafted id', async () => {
    const { res } = await importPicks([
      basePdfFile,
      { ...basePdfFile, id: '../about' },
    ]);

    expect(res.statusCode).toBe(400);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });
});

describe('handleGoogleDrive — the Drive access token and id length', () => {
  const realLookingToken = 'ya29.a0AfB_byC1-2.3_4~5+6/7=';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getOwner).mockReset();
    vi.mocked(getOwner).mockReturnValue(null);
    mockedAxios.get.mockResolvedValue({
      data: Buffer.from('fake content'),
    } as never);
  });

  async function importWith(picks: object[], googleDriveAuth: unknown) {
    const req = {
      body: { files: JSON.stringify(picks), googleDriveAuth },
    } as unknown as express.Request;
    const res = makeRes();
    const handleUpload = vi.fn();
    await handleGoogleDrive(
      req,
      res as unknown as express.Response,
      handleUpload
    );
    return { res, handleUpload };
  }

  it('sends a real access token unchanged as the bearer token', async () => {
    const { handleUpload } = await importWith([basePdfFile], realLookingToken);

    expect(configOfCall(0).headers).toEqual({
      Authorization: `Bearer ${realLookingToken}`,
    });
    expect(handleUpload).toHaveBeenCalled();
  });

  it('accepts a token at the 4096-character cap', async () => {
    const { handleUpload } = await importWith([basePdfFile], 'a'.repeat(4096));

    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    expect(handleUpload).toHaveBeenCalled();
  });

  it.each([
    ['a list, as a repeated form field arrives', ['token-a', 'token-b']],
    ['a number', 12345],
    ['an object', { token: 'x' }],
    ['a boolean', true],
    ['an empty string', ''],
    ['over the 4096-character cap', 'a'.repeat(4097)],
  ])(
    'answers a token that is %s with the auth-missing 400 and fetches nothing',
    async (_label, googleDriveAuth) => {
      const { res, handleUpload } = await importWith(
        [basePdfFile],
        googleDriveAuth
      );

      expect(res.statusCode).toBe(400);
      expect(res.sentBody).toBe('Google Drive authentication is missing.');
      expect(mockedAxios.get).not.toHaveBeenCalled();
      expect(handleUpload).not.toHaveBeenCalled();
    }
  );

  it('accepts an id at the 255-character cap', async () => {
    const id = 'a'.repeat(255);
    const { handleUpload } = await importWith(
      [{ ...basePdfFile, id }],
      realLookingToken
    );

    expect(mockedAxios.get).toHaveBeenCalledWith(
      'google_drive',
      `https://www.googleapis.com/drive/v3/files/${id}?alt=media`,
      expect.anything()
    );
    expect(handleUpload).toHaveBeenCalled();
  });

  it('answers an id over the 255-character cap with the no-files 400 and fetches nothing', async () => {
    const { res, handleUpload } = await importWith(
      [{ ...basePdfFile, id: 'a'.repeat(256) }],
      realLookingToken
    );

    expect(res.statusCode).toBe(400);
    expect(res.sentBody).toBe(
      'No Google Drive files selected, one is required.'
    );
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
  });
  it("refuses a signed-in caller's 256-character id before saving it to the 255-character column", async () => {
    vi.mocked(getOwner).mockReturnValue(42);
    const { res, handleUpload } = await importWith(
      [{ ...basePdfFile, id: 'a'.repeat(256) }],
      realLookingToken
    );

    expect(res.statusCode).toBe(400);
    expect(res.sentBody).toBe(
      'No Google Drive files selected, one is required.'
    );
    expect(GoogleDriveRepository).not.toHaveBeenCalled();
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(handleUpload).not.toHaveBeenCalled();
  });

  it.each([
    ['a signed-in caller', 42, 1],
    ['a signed-out caller', null, 0],
  ])(
    "converts %s's pick with a 300-character name and url under the full name",
    async (_label, owner, savedTimes) => {
      vi.mocked(getOwner).mockReturnValue(owner);
      const name = 'a'.repeat(300) + '.pdf';
      const req = {
        body: {
          files: JSON.stringify([
            { ...basePdfFile, name, url: 'u'.repeat(300) },
          ]),
          googleDriveAuth: realLookingToken,
        },
      } as unknown as express.Request & {
        files?: { originalname: string }[];
      };
      const handleUpload = vi.fn();

      await handleGoogleDrive(
        req,
        makeRes() as unknown as express.Response,
        handleUpload
      );

      const savedRepo = vi.mocked(GoogleDriveRepository).mock.results[0]
        .value as { saveFiles: ReturnType<typeof vi.fn> };
      expect(savedRepo.saveFiles).toHaveBeenCalledTimes(savedTimes);
      expect(handleUpload).toHaveBeenCalledTimes(1);
      expect(req.files?.map((file) => file.originalname)).toEqual([name]);
    }
  );
});
