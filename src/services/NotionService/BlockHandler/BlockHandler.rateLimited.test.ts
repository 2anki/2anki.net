import { vi } from 'vitest';
import { APIErrorCode } from '@notionhq/client';
import type { BlockObjectResponse } from '@notionhq/client/build/src/api-endpoints';

import { setupTests } from '../../../test/configure-jest';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import CardOption from '../../../lib/parser/Settings/CardOption';
import BlockHandler from './BlockHandler';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { NOTION_JOB_STALE_MS } from '../../../usecases/jobs/ClaimJobForRestartUseCase';

const ROOT_ID = '0f3c2b1a-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const READABLE_ID = '11111111-1111-4111-8111-111111111111';
const LIMITED_ID = '22222222-2222-4222-8222-222222222222';
const WRAPPER_ID = '33333333-3333-4333-8333-333333333333';
const DATABASE_ID = '55555555-5555-4555-8555-555555555555';
const DATA_SOURCE_ID = '66666666-6666-4666-8666-666666666666';
const TEN_MINUTES_MS = 600_000;
const ONE_HOUR_MS = 3_600_000;

function richText(text: string) {
  return [
    {
      type: 'text',
      text: { content: text, link: null },
      annotations: {
        bold: false,
        italic: false,
        strikethrough: false,
        underline: false,
        code: false,
        color: 'default',
      },
      plain_text: text,
      href: null,
    },
  ];
}

function block(
  id: string,
  type: string,
  content: Record<string, unknown>,
  hasChildren: boolean
) {
  return {
    object: 'block',
    id,
    parent: { type: 'page_id', page_id: ROOT_ID },
    created_time: '2026-01-01T00:00:00.000Z',
    last_edited_time: '2026-01-01T00:00:00.000Z',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: hasChildren,
    archived: false,
    in_trash: false,
    type,
    [type]: content,
  };
}

function textBlock(id: string, type: string, text: string, children = true) {
  return block(
    id,
    type,
    {
      rich_text: richText(text),
      color: 'default',
      ...(type.startsWith('heading') ? { is_toggleable: true } : {}),
    },
    children
  );
}

const answer = textBlock(
  '44444444-4444-4444-8444-444444444444',
  'paragraph',
  'Retrieving from memory',
  false
);

type Children = Record<string, ReturnType<typeof block>[]>;

const twoToggles: Children = {
  [ROOT_ID]: [
    textBlock(READABLE_ID, 'toggle', 'What is recall?'),
    textBlock(LIMITED_ID, 'toggle', 'What is spacing?'),
  ],
  [READABLE_ID]: [answer],
  [LIMITED_ID]: [answer],
};

function json(body: unknown, status = 200, headers = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function rateLimited(retryAfterSeconds: number): Response {
  return json(
    { object: 'error', status: 429, code: 'rate_limited', message: 'slow' },
    429,
    { 'retry-after': String(retryAfterSeconds) }
  );
}

function rateLimitedByEdge(retryAfterSeconds: number): Response {
  return new Response('error code: 1015', {
    status: 429,
    headers: { 'retry-after': String(retryAfterSeconds) },
  });
}

function compact(id: string): string {
  return id.replaceAll('-', '');
}

function stubNotion(
  children: Children,
  limited: (requestsSoFar: number) => Response | null,
  limitedIds = [LIMITED_ID]
) {
  const requestsById = new Map(limitedIds.map((id) => [compact(id), 0]));
  const byId = new Map(
    Object.entries(children).map(([id, blocks]) => [compact(id), blocks])
  );
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    const id = compact(/blocks\/([^/]+)\/children/.exec(url)?.[1] ?? '');
    if (url.includes('/query')) {
      return json({
        object: 'list',
        results: [{ object: 'page', id: ROOT_ID, properties: {} }],
        next_cursor: null,
        has_more: false,
        type: 'page_or_data_source',
        page_or_data_source: {},
      });
    }
    if (/\/databases\//.test(url)) {
      return json({
        object: 'database',
        id: DATABASE_ID,
        title: [],
        data_sources: [{ id: DATA_SOURCE_ID, name: 'Rows' }],
      });
    }
    if (/\/data_sources\//.test(url)) {
      return json({
        object: 'data_source',
        id: DATA_SOURCE_ID,
        title: [],
        properties: {},
      });
    }
    if (id === '') {
      return json({ object: 'page', id: ROOT_ID, properties: {} });
    }
    const requestsSoFar = requestsById.get(id);
    if (requestsSoFar != null) {
      const refusal = limited(requestsSoFar);
      requestsById.set(id, requestsSoFar + 1);
      if (refusal != null) {
        return refusal;
      }
    }
    return json({
      object: 'list',
      results: byId.get(id) ?? [],
      next_cursor: null,
      has_more: false,
      type: 'block',
      block: {},
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    limitedRequestCount: () =>
      [...requestsById.values()].reduce((sum, count) => sum + count, 0),
  };
}

function newHandler(settings: Record<string, string> = {}): BlockHandler {
  return new BlockHandler(
    new CustomExporter('', new Workspace(true, 'fs').location),
    new NotionAPIWrapper('test-token', '1'),
    new CardOption(settings)
  );
}

async function convert(
  handler = newHandler(),
  parentType = 'page',
  topLevelId = ROOT_ID,
  elapsedMs = TEN_MINUTES_MS
) {
  const settled = Promise.allSettled([
    handler.findFlashcards({
      parentType,
      topLevelId,
      rules: new ParserRules(),
      decks: [],
      parentName: '',
    }),
  ]);
  await vi.advanceTimersByTimeAsync(elapsedMs);
  const [result] = await settled;
  return result;
}

function backsOf(result: Awaited<ReturnType<typeof convert>>): string[] {
  return result.status === 'fulfilled'
    ? result.value.flatMap((deck) => deck.cards.map((card) => card.back))
    : [];
}

const rateLimitFailure = {
  status: 'rejected',
  reason: { code: APIErrorCode.RateLimited, status: 429 },
};

describe('BlockHandler when Notion rate-limits a conversion', () => {
  beforeEach(() => {
    setupTests();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits the 45 seconds Notion asks for and keeps the answer', async () => {
    const start = Date.now();
    const notion = stubNotion(twoToggles, () => {
      const waitedMs = Date.now() - start;
      return waitedMs < 45_000 ? rateLimited(45) : null;
    });

    const result = await convert();

    expect(result.status).toBe('fulfilled');
    expect(backsOf(result)).toEqual([
      expect.stringContaining('Retrieving from memory'),
      expect.stringContaining('Retrieving from memory'),
    ]);
    expect(notion.limitedRequestCount()).toBe(2);
  });

  it('waits the 60 seconds Notion asks for on an answer and logs the recovery under the job', async () => {
    const start = Date.now();
    stubNotion(twoToggles, () =>
      Date.now() - start < 60_000 ? rateLimited(60) : null
    );
    const handler = newHandler();
    handler.api.logPrefix = '[conversion] job=42 request=r1';

    const result = await convert(handler);

    expect(backsOf(result)).toEqual([
      expect.stringContaining('Retrieving from memory'),
      expect.stringContaining('Retrieving from memory'),
    ]);
    expect(console.warn).toHaveBeenCalledWith(
      '[conversion] job=42 request=r1 [withRetry:blocks.children.list] attempt 1/5 failed (APIResponseError rate_limited, retry-after 60); retrying in 60000ms'
    );
    expect(console.info).toHaveBeenCalledWith(
      '[conversion] job=42 request=r1 [withRetry:blocks.children.list] recovered on attempt 2/5'
    );
  });

  it('logs the answer fetch as exhausted under the job when Notion never stops refusing', async () => {
    stubNotion(twoToggles, () => rateLimited(60));
    const handler = newHandler();
    handler.api.logPrefix = '[conversion] job=42 request=r1';

    expect(await convert(handler)).toMatchObject(rateLimitFailure);
    expect(console.warn).toHaveBeenCalledWith(
      '[conversion] job=42 request=r1 [withRetry:blocks.children.list] exhausted 5/5 (APIResponseError rate_limited, retry-after 60)'
    );
  });

  it('keeps the answer when Notion refuses the first four requests', async () => {
    const notion = stubNotion(twoToggles, (requests) =>
      requests < 4 ? rateLimited(20) : null
    );

    const result = await convert();

    expect(result.status).toBe('fulfilled');
    expect(backsOf(result)).toEqual([
      expect.stringContaining('Retrieving from memory'),
      expect.stringContaining('Retrieving from memory'),
    ]);
    expect(notion.limitedRequestCount()).toBe(5);
  });

  it('waits out a 429 that is not Notion JSON and keeps the answer', async () => {
    const start = Date.now();
    const notion = stubNotion(twoToggles, () =>
      Date.now() - start < 45_000 ? rateLimitedByEdge(45) : null
    );

    const result = await convert();

    expect(backsOf(result)).toEqual([
      expect.stringContaining('Retrieving from memory'),
      expect.stringContaining('Retrieving from memory'),
    ]);
    expect(notion.limitedRequestCount()).toBe(2);
  });

  it('fails after five requests when a 429 that is not Notion JSON never clears', async () => {
    const notion = stubNotion(twoToggles, () => rateLimitedByEdge(45));

    expect(await convert()).toMatchObject({
      status: 'rejected',
      reason: { status: 429 },
    });
    expect(notion.limitedRequestCount()).toBe(5);
  });

  it('keeps the job fresh while several answers each recover late', async () => {
    const toggleIds = Array.from(
      { length: 8 },
      (_, index) => `7777777${index}-7777-4777-8777-777777777777`
    );
    const children: Children = {
      [ROOT_ID]: toggleIds.map((id) => textBlock(id, 'toggle', `Card ${id}`)),
      ...Object.fromEntries(toggleIds.map((id) => [id, [answer]])),
    };
    stubNotion(
      children,
      (requests) => (requests < 4 ? rateLimited(45) : null),
      toggleIds
    );
    const start = Date.now();
    const beats = [start];
    const handler = newHandler();
    handler.heartbeat = async () => {
      beats.push(Date.now());
      return true;
    };

    const result = await convert(handler, 'page', ROOT_ID, ONE_HOUR_MS);

    expect(backsOf(result)).toHaveLength(8);
    const gaps = beats.slice(1).map((beat, index) => beat - beats[index]);
    expect(beats[beats.length - 1] - start).toBeGreaterThan(
      NOTION_JOB_STALE_MS
    );
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60_000);
  });

  it('stops sending job heartbeats once the conversion has ended', async () => {
    stubNotion(twoToggles, () => rateLimited(45));
    const handler = newHandler();
    const heartbeat = vi.fn(async () => true);
    handler.heartbeat = heartbeat;
    await convert(handler);
    const beatsInConversion = heartbeat.mock.calls.length;

    const preview = handler.getBackSide(
      twoToggles[ROOT_ID][1] as unknown as BlockObjectResponse,
      false
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await preview;

    expect(beatsInConversion).toBe(4);
    expect(heartbeat).toHaveBeenCalledTimes(beatsInConversion);
  });

  it('fails when Notion refuses the read that promotes nested toggles', async () => {
    const notion = stubNotion(
      {
        [ROOT_ID]: [textBlock(LIMITED_ID, 'toggle', 'What is recall?')],
        [LIMITED_ID]: [answer],
      },
      (requests) => (requests === 0 ? null : rateLimited(45))
    );

    expect(
      await convert(newHandler({ 'promote-nested-toggles': 'true' }))
    ).toMatchObject(rateLimitFailure);
    expect(notion.limitedRequestCount()).toBe(6);
  });

  it('fails with the rate-limit error instead of shipping a card without its answer', async () => {
    const notion = stubNotion(twoToggles, () => rateLimited(45));

    expect(await convert()).toMatchObject(rateLimitFailure);
    expect(notion.limitedRequestCount()).toBe(5);
  });

  it.each<[string, Children]>([
    [
      'a list item inside an answer',
      {
        [ROOT_ID]: [textBlock(READABLE_ID, 'toggle', 'What is recall?')],
        [READABLE_ID]: [
          textBlock(LIMITED_ID, 'bulleted_list_item', 'First point'),
        ],
      },
    ],
    [
      'a synced block',
      {
        [ROOT_ID]: [
          textBlock(READABLE_ID, 'toggle', 'What is recall?'),
          block(LIMITED_ID, 'synced_block', { synced_from: null }, true),
        ],
        [READABLE_ID]: [answer],
      },
    ],
    [
      'a column',
      {
        [ROOT_ID]: [
          textBlock(READABLE_ID, 'toggle', 'What is recall?'),
          block(WRAPPER_ID, 'column_list', {}, true),
        ],
        [READABLE_ID]: [answer],
        [WRAPPER_ID]: [block(LIMITED_ID, 'column', {}, true)],
      },
    ],
    [
      'a toggle heading',
      {
        [ROOT_ID]: [
          textBlock(READABLE_ID, 'toggle', 'What is recall?'),
          textBlock(LIMITED_ID, 'heading_2', 'Chapter 1'),
        ],
        [READABLE_ID]: [answer],
      },
    ],
    [
      'a list item that wraps toggles',
      {
        [ROOT_ID]: [
          textBlock(READABLE_ID, 'toggle', 'What is recall?'),
          textBlock(LIMITED_ID, 'bulleted_list_item', 'Chapter 1'),
        ],
        [READABLE_ID]: [answer],
      },
    ],
  ])('fails when Notion keeps refusing %s', async (_label, children) => {
    stubNotion(children, () => rateLimited(45));

    expect(await convert()).toMatchObject(rateLimitFailure);
  });

  it('fails when Notion keeps refusing an answer on a database row page', async () => {
    const notion = stubNotion(twoToggles, () => rateLimited(45));

    expect(await convert(newHandler(), 'database', DATABASE_ID)).toMatchObject(
      rateLimitFailure
    );
    expect(notion.limitedRequestCount()).toBe(5);
  });

  it('goes back to three requests and no back once the conversion has ended', async () => {
    const notion = stubNotion(twoToggles, () => rateLimited(45));
    const handler = newHandler();
    await convert(handler);
    const requestsInConversion = notion.limitedRequestCount();

    const preview = handler.getBackSide(
      twoToggles[ROOT_ID][1] as unknown as BlockObjectResponse,
      false
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await preview).toBeNull();
    expect(notion.limitedRequestCount() - requestsInConversion).toBe(3);
  });

  it('holds a second conversion on the same connection through the first one’s 429, so Notion refuses once and both keep every answer', async () => {
    let blockedUntil: number | null = null;
    let refusals = 0;
    stubNotion(twoToggles, () => {
      const now = Date.now();
      if (blockedUntil == null) {
        blockedUntil = now + 30_000;
      } else if (now >= blockedUntil) {
        return null;
      }
      refusals += 1;
      return rateLimited(Math.ceil((blockedUntil - now) / 1000));
    }, [LIMITED_ID, READABLE_ID, ROOT_ID]);
    const rules = new ParserRules();
    const run = (handler: BlockHandler) =>
      handler.findFlashcards({
        parentType: 'page',
        topLevelId: ROOT_ID,
        rules,
        decks: [],
        parentName: '',
      });
    const first = run(newHandler());
    await vi.advanceTimersByTimeAsync(10);

    const settled = Promise.allSettled([first, run(newHandler())]);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS);
    const results = await settled;

    expect(results.map((result) => backsOf(result))).toEqual([
      [
        expect.stringContaining('Retrieving from memory'),
        expect.stringContaining('Retrieving from memory'),
      ],
      [
        expect.stringContaining('Retrieving from memory'),
        expect.stringContaining('Retrieving from memory'),
      ],
    ]);
    expect(refusals).toBe(1);
  });

  it('returns no back after three requests for a block preview outside a conversion', async () => {
    const notion = stubNotion(twoToggles, () => rateLimited(45));
    const preview = newHandler().getBackSide(
      twoToggles[ROOT_ID][1] as unknown as BlockObjectResponse,
      false
    );
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await preview).toBeNull();
    expect(notion.limitedRequestCount()).toBe(3);
  });
});
