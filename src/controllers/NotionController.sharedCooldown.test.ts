import { vi } from 'vitest';
import express from 'express';

import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import NotionAPIWrapper from '../services/NotionService/NotionAPIWrapper';
import { notionTokenCooldowns } from '../services/NotionService/helpers/notionTokenCooldown';

vi.mock('../services/events/track', () => ({
  __esModule: true,
  track: vi.fn(),
}));
vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

const PAGE_ID = '363e39e63d4644149af90fccf8c8d913';
const TOKEN = 'held-token';

function json(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}

function stubNotion() {
  const sentAt: number[] = [];
  const fetchMock = vi.fn(async (input: unknown) => {
    sentAt.push(Date.now());
    if (String(input).includes('/children')) {
      return json({
        object: 'list',
        results: [],
        next_cursor: null,
        has_more: false,
        type: 'block',
        block: {},
      });
    }
    return json({
      object: 'page',
      id: PAGE_ID,
      url: 'https://www.notion.so/page',
      properties: {
        title: { id: 'title', type: 'title', title: [] },
      },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return sentAt;
}

async function preview(sentAt: number[]) {
  const service = {
    getNotionAPI: vi.fn(async () => new NotionAPIWrapper(TOKEN, 'owner1')),
  } as unknown as NotionService;
  const controller = new NotionController(service);
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    locals: { owner: 'owner1' },
  };
  sentAt.length = 0;
  const start = Date.now();
  const done = controller.previewPage(
    { params: { id: PAGE_ID }, query: {} } as unknown as express.Request,
    res as unknown as express.Response
  );
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
  return {
    res,
    lastSentAfterMs: Math.max(...sentAt) - start,
    sends: sentAt.length,
  };
}

describe('NotionController preview on a Notion connection another job was refused on', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeAll(async () => {
    await import('../data_layer/ParserRulesRepository');
  });

  it('answers with the same status and body, its Notion calls sent at most 10 seconds later', async () => {
    const sentAt = stubNotion();
    const free = await preview(sentAt);

    notionTokenCooldowns.forToken(TOKEN).holdFor(60_000, '[conversion]');
    const held = await preview(sentAt);

    expect(free.lastSentAfterMs).toBe(0);
    expect(held.sends).toBe(free.sends);
    expect(held.res.status).not.toHaveBeenCalled();
    expect(held.res.json.mock.calls).toEqual(free.res.json.mock.calls);
    expect(held.res.json.mock.calls[0][0]).toMatchObject({
      blocks: [],
      nextCursor: null,
      hasMore: false,
      pageUrl: 'https://www.notion.so/page',
    });
    expect(held.lastSentAfterMs).toBeGreaterThan(0);
    expect(held.lastSentAfterMs).toBeLessThanOrEqual(10_000);
  });
});
