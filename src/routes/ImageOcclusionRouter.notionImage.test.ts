import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

const notionSdk = vi.hoisted(() => ({ blocksRetrieve: vi.fn() }));

vi.mock('@notionhq/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@notionhq/client')>();
  return {
    ...actual,
    Client: vi.fn(function () {
      return { blocks: { retrieve: notionSdk.blocksRetrieve } };
    }),
  };
});

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/IoDraftRepository', () => ({
  IoDraftRepository: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../data_layer/NotionRespository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { getNotionToken: vi.fn().mockResolvedValue('notion-token') };
  }),
}));

vi.mock('../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase', () => ({
  buildPhotoToFlashcardsUseCase: vi.fn().mockReturnValue({}),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const attach = (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    res.locals.owner = 42;
    next();
  };
  return {
    __esModule: true,
    default: attach,
    OptionalAuthentication: attach,
  };
});

import ImageOcclusionRouter from './ImageOcclusionRouter';
import ErrorHandler from './middleware/ErrorHandler';
import { INTERNAL_FAULT_MESSAGE } from '../lib/errors/internalFault';

const VALID_ID = '12345678-1234-1234-1234-123456789012';
const INTERNAL_TEXT =
  'body failed validation: block_id internal-shard-7 request_id 9f1c-secret';

const notionError = (code: APIErrorCode, status: number): APIResponseError =>
  new APIResponseError({
    code,
    status,
    message: INTERNAL_TEXT,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c-secret',
  });

describe('POST /api/image-occlusion/draft/notion-image errors', () => {
  let server: http.Server;
  let baseUrl: string;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(ImageOcclusionRouter());
    app.use(
      (
        err: Error,
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (err) {
          void ErrorHandler(res, req, err);
          return;
        }
        next();
      }
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    notionSdk.blocksRetrieve.mockReset();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const postBlockIds = (blockIds: string[]) =>
    fetch(`${baseUrl}/api/image-occlusion/draft/notion-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockIds }),
    });

  it('answers a Notion 400 with status 400 and no Notion error text', async () => {
    notionSdk.blocksRetrieve.mockRejectedValue(
      notionError(APIErrorCode.ValidationError, 400)
    );

    const res = await postBlockIds([VALID_ID]);
    const body = (await res.json()) as { message: string };

    expect(res.status).toBe(400);
    expect(Object.keys(body)).toEqual(['message']);
    expect(body.message).toBe(
      "We couldn't import those images from Notion. Try again in a minute."
    );
    expect(JSON.stringify(body)).not.toContain('request_id');
    expect(JSON.stringify(body)).not.toContain('internal-shard-7');
  });

  it('keeps naming the block ID a user sent that is not a Notion ID', async () => {
    const res = await postBlockIds(['not-a-notion-id']);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      message: 'Invalid block ID: not-a-notion-id',
    });
    expect(notionSdk.blocksRetrieve).not.toHaveBeenCalled();
  });

  it('answers a restricted Notion block with the sharing copy, not Notion text', async () => {
    notionSdk.blocksRetrieve.mockRejectedValue(
      notionError(APIErrorCode.RestrictedResource, 403)
    );

    const res = await postBlockIds([VALID_ID]);
    const body = (await res.json()) as { code: string; message: string };

    expect(res.status).toBe(403);
    expect(body).toEqual({
      code: 'notion_object_not_found',
      message:
        "We couldn't open that Notion page. Share it with the 2anki integration in Notion, then try again.",
    });
  });

  it('answers an unmapped Notion error with our copy, not Notion text', async () => {
    notionSdk.blocksRetrieve.mockRejectedValue(
      notionError(APIErrorCode.ConflictError, 409)
    );

    const res = await postBlockIds([VALID_ID]);
    const body = (await res.json()) as { code: string; message: string };

    expect(res.status).toBe(400);
    expect(body).toEqual({ code: 'unknown', message: INTERNAL_FAULT_MESSAGE });
    expect(JSON.stringify(body)).not.toContain('internal-shard-7');
  });
});
