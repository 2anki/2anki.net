import { vi, type Mock } from 'vitest';
import express from 'express';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

const notionSdk = vi.hoisted(() => ({ fail: vi.fn() }));

vi.mock('@notionhq/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@notionhq/client')>();
  return {
    ...actual,
    Client: vi.fn(function () {
      return {
        search: notionSdk.fail,
        blocks: { children: { list: notionSdk.fail } },
        databases: { retrieve: notionSdk.fail },
        dataSources: { query: notionSdk.fail },
        pages: { retrieve: notionSdk.fail },
      };
    }),
  };
});

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import type { INotionRepository } from '../data_layer/NotionRespository';
import type NotionTokens from '../data_layer/public/NotionTokens';
import { invalidateTopLevelPagesForOwner } from '../services/NotionService/topLevelPagesCache';

const OWNER = 42;
const DATABASE_ID = '12345678-1234-1234-1234-123456789012';

const INTERNAL_TEXT =
  'body failed validation: body.filter internal-shard-7 request_id 9f1c-secret';

const notionError = (code: APIErrorCode, status: number) =>
  new APIResponseError({
    code,
    status,
    message: INTERNAL_TEXT,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c-secret',
  });

const UNMAPPED_NOTION_ANSWER = {
  status: 400,
  body: {
    message:
      'Notion turned that request down. Check that the page is shared with the 2anki integration in Notion, then try again. If it keeps happening, email support@2anki.net.',
  },
};

const connectedNotionRepository = (): INotionRepository => ({
  getNotionData: vi.fn().mockResolvedValue({
    token: 'sealed-token',
    invalidated_at: null,
    workspace_name: 'Workspace',
  } as unknown as NotionTokens),
  getNotionToken: vi.fn().mockResolvedValue('notion-token'),
  saveNotionToken: vi.fn(),
  deleteBlocksByOwner: vi.fn(),
  deleteNotionData: vi.fn(),
  markTokenInvalid: vi.fn(),
  clearTokenInvalid: vi.fn(),
  setReconnectEmailSent: vi.fn(),
  isBotHeldByAnotherOwner: vi.fn().mockResolvedValue(false),
});

interface FakeResponse {
  locals: { owner: number };
  status: Mock;
  json: Mock;
  send: Mock;
}

const makeResponse = (): FakeResponse => {
  const res = { locals: { owner: OWNER } } as FakeResponse;
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  res.send = vi.fn(() => res);
  return res;
};

const makeController = () =>
  new NotionController(new NotionService(connectedNotionRepository()));

const request = (body: object, params: object = {}) =>
  ({ body, params, query: { parent: 'block' } }) as unknown as express.Request;

type Handler = (
  controller: NotionController,
  res: express.Response
) => Promise<unknown>;

const handlers: Array<
  [string, Handler, { status: number; body: { message: string } }]
> = [
  [
    'POST /api/notion/pages',
    (controller, res) => controller.search(request({ query: 'bio' }), res),
    UNMAPPED_NOTION_ANSWER,
  ],
  [
    'POST /api/notion/top-level-pages',
    (controller, res) =>
      controller.searchTopLevelPages(request({ query: 'bio' }), res),
    UNMAPPED_NOTION_ANSWER,
  ],
  [
    'GET /api/notion/database/:id',
    (controller, res) =>
      controller.getDatabase(request({}, { id: DATABASE_ID }), res),
    {
      status: 500,
      body: {
        message:
          'Failed to load the Notion database. It may have been deleted or access was revoked.',
      },
    },
  ],
  [
    'GET /api/notion/database/query/:id',
    (controller, res) =>
      controller.queryDatabase(request({}, { id: DATABASE_ID }), res),
    UNMAPPED_NOTION_ANSWER,
  ],
  [
    'GET /api/notion/database/:id/preview',
    (controller, res) =>
      controller.previewDatabase(request({}, { id: DATABASE_ID }), res),
    UNMAPPED_NOTION_ANSWER,
  ],
  [
    'GET /api/notion/preview/:id',
    (controller, res) =>
      controller.previewPage(request({}, { id: 'page-1' }), res),
    UNMAPPED_NOTION_ANSWER,
  ],
];

describe('NotionController — Notion error text never reaches the client', () => {
  beforeEach(() => {
    notionSdk.fail.mockReset();
    invalidateTopLevelPagesForOwner(OWNER);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(handlers)(
    '%s answers an unmapped Notion error with fixed copy',
    async (_route, handle, expected) => {
      notionSdk.fail.mockRejectedValue(
        notionError(APIErrorCode.ValidationError, 400)
      );
      const res = makeResponse();

      await handle(makeController(), res as unknown as express.Response);

      expect(notionSdk.fail).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(expected.status);
      expect(res.json).toHaveBeenCalledWith(expected.body);
      expect(JSON.stringify(res.json.mock.calls)).not.toContain('request_id');
    }
  );

  it.each(handlers)(
    '%s answers a restricted Notion resource with fixed copy, not Notion text',
    async (_route, handle, expected) => {
      notionSdk.fail.mockRejectedValue(
        notionError(APIErrorCode.RestrictedResource, 403)
      );
      const res = makeResponse();
      const keepsNotionStatus = expected === UNMAPPED_NOTION_ANSWER;

      await handle(makeController(), res as unknown as express.Response);

      expect(res.status).toHaveBeenCalledWith(
        keepsNotionStatus ? 403 : expected.status
      );
      expect(res.json).toHaveBeenCalledWith(expected.body);
      expect(JSON.stringify(res.json.mock.calls)).not.toContain('request_id');
    }
  );
});
