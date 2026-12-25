import { vi, type Mock } from 'vitest';
import express from 'express';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

import NotionController from './NotionController';
import type NotionService from '../services/NotionService';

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

const UNMAPPED_NOTION_MESSAGE =
  "Notion couldn't complete that request. Try again in a minute, and if it keeps happening email support@2anki.net.";

interface FakeResponse {
  locals: { owner: number };
  status: Mock;
  json: Mock;
  send: Mock;
}

const makeResponse = (): FakeResponse => {
  const res = { locals: { owner: 42 } } as FakeResponse;
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  res.send = vi.fn(() => res);
  return res;
};

const makeController = (failure: unknown) => {
  const service = {
    getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
    search: vi.fn().mockRejectedValue(failure),
    searchTopLevelPages: vi.fn().mockRejectedValue(failure),
    getNotionAPI: vi.fn().mockResolvedValue({
      queryDatabase: vi.fn().mockRejectedValue(failure),
      listBlocksPage: vi.fn().mockRejectedValue(failure),
    }),
  };
  return new NotionController(service as unknown as NotionService);
};

const request = (body: object, params: object = {}) =>
  ({ body, params, query: { parent: 'block' } }) as unknown as express.Request;

type Handler = (
  controller: NotionController,
  res: express.Response
) => Promise<unknown>;

const handlers: Array<[string, Handler]> = [
  [
    'POST /api/notion/pages',
    (controller, res) => controller.search(request({ query: 'bio' }), res),
  ],
  [
    'POST /api/notion/top-level-pages',
    (controller, res) =>
      controller.searchTopLevelPages(request({ query: 'bio' }), res),
  ],
  [
    'GET /api/notion/database/query/:id',
    (controller, res) =>
      controller.queryDatabase(request({}, { id: 'db-1' }), res),
  ],
  [
    'GET /api/notion/preview/:id',
    (controller, res) =>
      controller.previewPage(request({}, { id: 'page-1' }), res),
  ],
];

describe('NotionController — Notion error text never reaches the client', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(handlers)(
    '%s answers an unmapped Notion error with its status and fixed copy',
    async (_route, handle) => {
      const res = makeResponse();

      await handle(
        makeController(notionError(APIErrorCode.ValidationError, 400)),
        res as unknown as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: UNMAPPED_NOTION_MESSAGE,
      });
      expect(JSON.stringify(res.json.mock.calls)).not.toContain('request_id');
    }
  );

  it.each(handlers)(
    '%s keeps the rate-limit copy for a mapped Notion error',
    async (_route, handle) => {
      const res = makeResponse();

      await handle(
        makeController(notionError(APIErrorCode.RateLimited, 429)),
        res as unknown as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.json).toHaveBeenCalledWith({
        code: 'notion_rate_limit',
        message:
          'Notion is rate-limiting us right now. Wait a minute and convert again.',
      });
    }
  );
});
