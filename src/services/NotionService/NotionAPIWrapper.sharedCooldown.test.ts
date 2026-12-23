import { vi } from 'vitest';

import NotionAPIWrapper from './NotionAPIWrapper';
import { notionBlockChildrenFetcherFactory } from '../ankify/notionBlockChildrenFetcher';

const PAGE_IDS = Array.from(
  { length: 6 },
  (_, index) => `1111111${index}-2222-4333-8444-555555555555`
);

function json(body: unknown, status = 200, headers = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function authorizationOf(init: unknown): string {
  const headers = (init as { headers?: Record<string, string> })?.headers;
  return headers?.authorization ?? headers?.Authorization ?? '';
}

function stubNotionThatRateLimitsOnce(
  retryAfterSeconds: number,
  limitedToken = 'shared-token'
) {
  const blockedUntil = new Map<string, number>();
  const refusals = new Map<string, number>();
  const fetchMock = vi.fn(async (input: unknown, init?: unknown) => {
    const token = authorizationOf(init);
    const now = Date.now();
    const until = blockedUntil.get(token);
    const tripsNow = until == null && token === `Bearer ${limitedToken}`;
    if (tripsNow || now < (until ?? 0)) {
      if (tripsNow) {
        blockedUntil.set(token, now + retryAfterSeconds * 1000);
      }
      refusals.set(token, (refusals.get(token) ?? 0) + 1);
      const remaining = Math.ceil(
        ((blockedUntil.get(token) ?? now) - now) / 1000
      );
      return json(
        { object: 'error', status: 429, code: 'rate_limited', message: 'slow' },
        429,
        { 'retry-after': String(Math.max(remaining, 1)) }
      );
    }
    const url = String(input);
    if (url.includes('/children')) {
      return json({
        object: 'list',
        results: [],
        next_cursor: null,
        has_more: false,
        type: 'block',
        block: {},
      });
    }
    return json({ object: 'page', id: /pages\/([^/?]+)/.exec(url)?.[1] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    refusalsFor: (token: string) => refusals.get(`Bearer ${token}`) ?? 0,
  };
}

describe('NotionAPIWrapper shares a 429 cooldown across calls on one token', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends no request while the cooldown runs, so one 429 stays one 429 for N later calls', async () => {
    const notion = stubNotionThatRateLimitsOnce(30);
    const api = new NotionAPIWrapper('shared-token', '1');
    const first = api.getPage(PAGE_IDS[0]);
    await vi.advanceTimersByTimeAsync(10);

    const later = PAGE_IDS.slice(1).map((id) => api.getPage(id));
    const settled = Promise.allSettled([first, ...later]);
    await vi.advanceTimersByTimeAsync(120_000);
    const results = await settled;

    expect(results.map((result) => result.status)).toEqual(
      PAGE_IDS.map(() => 'fulfilled')
    );
    expect(notion.refusalsFor('shared-token')).toBe(1);
  });

  it('holds a second wrapper built from the same token', async () => {
    const notion = stubNotionThatRateLimitsOnce(30);
    const conversion = new NotionAPIWrapper('shared-token', '1');
    const preview = new NotionAPIWrapper('shared-token', '1');
    const first = conversion.getPage(PAGE_IDS[0]);
    await vi.advanceTimersByTimeAsync(10);

    const settled = Promise.allSettled([first, preview.getPage(PAGE_IDS[1])]);
    await vi.advanceTimersByTimeAsync(120_000);
    const results = await settled;

    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    expect(notion.refusalsFor('shared-token')).toBe(1);
  });

  it('holds the Auto Sync block fetcher on the token a conversion was refused on', async () => {
    const notion = stubNotionThatRateLimitsOnce(30);
    const conversion = new NotionAPIWrapper('shared-token', '1');
    const first = conversion.getPage(PAGE_IDS[0]);
    await vi.advanceTimersByTimeAsync(10);

    const fetchChildren = notionBlockChildrenFetcherFactory('shared-token');
    const settled = Promise.allSettled([first, fetchChildren(PAGE_IDS[1])]);
    await vi.advanceTimersByTimeAsync(120_000);
    const results = await settled;

    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    expect(notion.refusalsFor('shared-token')).toBe(1);
  });

  it('does not hold calls made with another token', async () => {
    const notion = stubNotionThatRateLimitsOnce(30, 'limited-token');
    const limited = new NotionAPIWrapper('limited-token', '1');
    const other = new NotionAPIWrapper('other-token', '2');
    const first = limited.getPage(PAGE_IDS[0]);
    await vi.advanceTimersByTimeAsync(10);

    let otherFinishedAt = -1;
    const start = Date.now();
    const otherRead = other.getBlocks({
      id: PAGE_IDS[1],
      type: 'page',
      createdAt: '',
      lastEditedAt: '',
    });
    const otherTracked = otherRead.then(
      () => {
        otherFinishedAt = Date.now();
      },
      () => {
        otherFinishedAt = Date.now();
      }
    );
    const settled = Promise.allSettled([first, otherTracked]);
    await vi.advanceTimersByTimeAsync(120_000);
    await settled;

    expect(notion.refusalsFor('limited-token')).toBe(1);
    expect(notion.refusalsFor('other-token')).toBe(0);
    expect(otherFinishedAt - start).toBeLessThan(1_000);
  });
});
