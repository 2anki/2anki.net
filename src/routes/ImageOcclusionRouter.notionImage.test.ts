import { vi, type Mock } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

import NotionAPIWrapper from '../services/NotionService/NotionAPIWrapper';

vi.mock('../services/NotionService/NotionAPIWrapper');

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

const VALID_ID = '12345678-1234-1234-1234-123456789012';
const INTERNAL_TEXT =
  'body failed validation: block_id internal-shard-7 request_id 9f1c-secret';

const notionValidationError = (): APIResponseError =>
  new APIResponseError({
    code: APIErrorCode.ValidationError,
    status: 400,
    message: INTERNAL_TEXT,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c-secret',
  });

describe('POST /api/image-occlusion/draft/notion-image errors', () => {
  let server: http.Server;
  let baseUrl: string;
  let mockGetBlock: Mock;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(ImageOcclusionRouter());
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
    mockGetBlock = vi.fn();
    vi.mocked(NotionAPIWrapper).mockImplementation(function () {
      return { getBlock: mockGetBlock } as unknown as NotionAPIWrapper;
    });
  });

  const postBlockIds = (blockIds: string[]) =>
    fetch(`${baseUrl}/api/image-occlusion/draft/notion-image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blockIds }),
    });

  it('answers a Notion 400 with status 400 and no Notion error text', async () => {
    mockGetBlock.mockRejectedValue(notionValidationError());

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
    expect(mockGetBlock).not.toHaveBeenCalled();
  });
});
