import { vi } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

import NotionAPIWrapper from './NotionAPIWrapper';
import type { IBlocksCacheRepository } from '../../data_layer/BlocksCacheRepository';
import ParserRules from '../../lib/parser/ParserRules';

function makeApiError(code: string, message: string): APIResponseError {
  const err = new Error(message);
  Object.setPrototypeOf(err, APIResponseError.prototype);
  Object.assign(err, { code, name: 'APIResponseError' });
  return err as unknown as APIResponseError;
}

const BLOCK = (id: string) => ({
  object: 'block',
  id,
  type: 'paragraph',
  paragraph: { rich_text: [] },
});

describe('NotionAPIWrapper.getBlocks cursor tolerance', () => {
  test('returns the blocks collected so far and skips the cache when a later cursor is invalidated', async () => {
    const cache: IBlocksCacheRepository = {
      get: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
    };
    const wrapper = new NotionAPIWrapper('test-token', '1', cache);

    let call = 0;
    const list = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return {
          object: 'list',
          type: 'block',
          block: {},
          results: [BLOCK('a')],
          has_more: true,
          next_cursor: 'cursor-page-2',
        };
      }
      throw makeApiError(
        APIErrorCode.ValidationError,
        'The start_cursor provided is invalid: 00000000-0000-0000-0000-000000000000'
      );
    });
    (
      wrapper as unknown as {
        notion: { blocks: { children: { list: unknown } } };
      }
    ).notion = {
      blocks: { children: { list } },
    } as unknown as NotionAPIWrapper['notion' & keyof NotionAPIWrapper];

    const response = await wrapper.getBlocks({
      createdAt: '2026-07-01T00:00:00.000Z',
      lastEditedAt: '2026-07-02T00:00:00.000Z',
      id: 'page-1',
      all: true,
      type: 'page',
    });

    expect(response.results.map((b) => (b as { id: string }).id)).toEqual([
      'a',
    ]);
    expect(cache.save).not.toHaveBeenCalled();
  });
});

type ListArgs = { block_id: string; start_cursor?: string };

function listPage(ids: string[], nextCursor: string | null) {
  return {
    object: 'list',
    type: 'block',
    block: {},
    results: ids.map(BLOCK),
    has_more: nextCursor != null,
    next_cursor: nextCursor,
  };
}

const FIRST_HUNDRED = Array.from({ length: 100 }, (_, i) => `first-${i}`);
const REST = ['rest-0', 'rest-1', 'rest-2'];

function useNotionList(wrapper: NotionAPIWrapper, list: unknown) {
  (
    wrapper as unknown as {
      notion: { blocks: { children: { list: unknown } } };
    }
  ).notion = {
    blocks: { children: { list } },
  } as unknown as NotionAPIWrapper['notion' & keyof NotionAPIWrapper];
}

function wrapperOverLongPage(cache: IBlocksCacheRepository) {
  const wrapper = new NotionAPIWrapper('test-token', '1', cache);
  const list = vi.fn(async ({ start_cursor }: ListArgs) =>
    start_cursor === 'cursor-page-2'
      ? listPage(REST, null)
      : listPage(FIRST_HUNDRED, 'cursor-page-2')
  );
  useNotionList(wrapper, list);
  return { wrapper, list };
}

function storingCache() {
  const rows = new Map<string, { results: unknown[]; has_more: boolean }>();
  const cache: IBlocksCacheRepository = {
    get: vi.fn(async ({ id }) => rows.get(id) as never),
    save: vi.fn(async ({ id, payload }) => {
      rows.set(id, structuredClone(payload));
    }),
  };
  return { cache, rows };
}

const LONG_PAGE = {
  createdAt: '2026-07-01T00:00:00.000Z',
  lastEditedAt: '2026-07-02T00:00:00.000Z',
  id: 'long-page',
  type: 'page' as const,
};

const idsOf = (response: { results: unknown[] }) =>
  response.results.map((block) => (block as { id: string }).id);

describe('NotionAPIWrapper.getBlocks cache and the free 100-block window', () => {
  test('does not cache the first 100 blocks of a longer page fetched for a free conversion', async () => {
    const { cache } = storingCache();
    const { wrapper } = wrapperOverLongPage(cache);

    const response = await wrapper.getBlocks({ ...LONG_PAGE, all: false });

    expect(response.results).toHaveLength(100);
    expect(cache.save).not.toHaveBeenCalled();
  });

  test('caches a page that fits in one fetch for a free conversion', async () => {
    const { cache, rows } = storingCache();
    const wrapper = new NotionAPIWrapper('test-token', '1', cache);
    useNotionList(
      wrapper,
      vi.fn(async () => listPage(['a'], null))
    );

    await wrapper.getBlocks({ ...LONG_PAGE, id: 'short-page', all: false });

    expect(rows.get('short-page')).toMatchObject({ has_more: false });
  });

  test('gives a paying conversion the whole page after a free conversion of the same unedited page', async () => {
    const { cache } = storingCache();
    const { wrapper } = wrapperOverLongPage(cache);

    await wrapper.getBlocks({ ...LONG_PAGE, all: false });
    const paid = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(idsOf(paid)).toEqual([...FIRST_HUNDRED, ...REST]);
  });

  test('refetches a page whose cached copy is a first window saved by an earlier free conversion', async () => {
    const { cache, rows } = storingCache();
    rows.set('long-page', listPage(FIRST_HUNDRED, 'cursor-page-2'));
    const { wrapper, list } = wrapperOverLongPage(cache);

    const paid = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(idsOf(paid)).toEqual([...FIRST_HUNDRED, ...REST]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(rows.get('long-page')?.results).toHaveLength(103);
  });

  test('reuses the cached copy of a long page that a paying conversion fetched in full', async () => {
    const { cache } = storingCache();
    const { wrapper, list } = wrapperOverLongPage(cache);

    await wrapper.getBlocks({ ...LONG_PAGE, all: true });
    const again = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(idsOf(again)).toEqual([...FIRST_HUNDRED, ...REST]);
    expect(list).toHaveBeenCalledTimes(2);
  });
});

const NOW = new Date('2026-07-10T12:00:00.000Z');
const EXPIRED = '2026-07-10T11:59:59.000Z';
const STILL_VALID = '2026-07-10T12:30:00.000Z';
const FRESH = '2026-07-10T13:00:00.000Z';

const HOSTED = (id: string, type: string, expiryTime: string) => ({
  object: 'block',
  id,
  type,
  [type]: {
    type: 'file',
    file: {
      url: `https://files.example.com/${id}?until=${expiryTime}`,
      expiry_time: expiryTime,
    },
    caption: [],
  },
});

const LINKED_IMAGE = (id: string) => ({
  object: 'block',
  id,
  type: 'image',
  image: {
    type: 'external',
    external: { url: `https://images.example.com/${id}.png` },
    caption: [],
  },
});

const wholeList = (results: unknown[]) => ({
  ...listPage([], null),
  results,
});

const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, index) => BLOCK(`text-${index}`));

describe('NotionAPIWrapper.getBlocks cache and expiring media links', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function wrapperOverCached(cached: unknown[], fresh: unknown[]) {
    const { cache, rows } = storingCache();
    rows.set('long-page', wholeList(cached));
    const wrapper = new NotionAPIWrapper('test-token', '1', cache);
    const list = vi.fn(async () => wholeList(fresh));
    useNotionList(wrapper, list);
    return { wrapper, list };
  }

  test.each(['image', 'audio', 'video', 'file'])(
    'refetches a cached list once when its %s link has expired, then reuses it',
    async (type) => {
      const { wrapper, list } = wrapperOverCached(
        [BLOCK('a'), HOSTED('m', type, EXPIRED)],
        [BLOCK('a'), HOSTED('m', type, FRESH)]
      );

      const first = await wrapper.getBlocks({ ...LONG_PAGE, all: true });
      const second = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

      expect(first.results[1]).toEqual(HOSTED('m', type, FRESH));
      expect(second.results[1]).toEqual(HOSTED('m', type, FRESH));
      expect(list).toHaveBeenCalledTimes(1);
    }
  );

  test.each([
    ['a media link that is still valid', [HOSTED('m', 'image', STILL_VALID)]],
    ['an image linked from another site', [LINKED_IMAGE('m')]],
    ['an expired pdf, which no card downloads', [HOSTED('m', 'pdf', EXPIRED)]],
    ['no media', [BLOCK('a')]],
    ['no blocks', []],
    [
      'fewer expired links than the list calls a refetch takes',
      [...paragraphs(100), HOSTED('m', 'image', EXPIRED)],
    ],
  ])('reuses a cached list holding %s', async (_name, cached) => {
    const { wrapper, list } = wrapperOverCached(cached, []);

    const response = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(response.results).toEqual(cached);
    expect(list).not.toHaveBeenCalled();
  });

  test('gives a paying block listing without edit dates fresh links', async () => {
    const { wrapper, list } = wrapperOverCached(
      [HOSTED('m', 'image', EXPIRED)],
      [HOSTED('m', 'image', FRESH)]
    );

    const response = await wrapper.getBlocks({
      createdAt: '',
      lastEditedAt: '',
      id: 'long-page',
      type: 'page',
      all: true,
    });

    expect(response.results).toEqual([HOSTED('m', 'image', FRESH)]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  test('reads page tags from a refetched list, which the next read reuses', async () => {
    const { wrapper, list } = wrapperOverCached(
      [HOSTED('m', 'image', EXPIRED)],
      [HOSTED('m', 'image', FRESH)]
    );
    const rules = new ParserRules();

    const tags = await wrapper.getTopLevelTags(
      LONG_PAGE.id,
      rules,
      LONG_PAGE.createdAt,
      LONG_PAGE.lastEditedAt
    );
    await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(tags).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  test('reads a free conversion from Notion whatever the cache holds', async () => {
    const { wrapper, list } = wrapperOverCached(
      [HOSTED('m', 'image', STILL_VALID)],
      [HOSTED('m', 'image', FRESH)]
    );

    const response = await wrapper.getBlocks({ ...LONG_PAGE, all: false });

    expect(response.results).toEqual([HOSTED('m', 'image', FRESH)]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  test('refetches a list of two windows that holds two expired links', async () => {
    const fresh = [...paragraphs(100), HOSTED('m', 'image', FRESH)];
    const { wrapper, list } = wrapperOverCached(
      [
        ...paragraphs(100),
        HOSTED('m', 'image', EXPIRED),
        HOSTED('n', 'image', EXPIRED),
      ],
      fresh
    );

    const response = await wrapper.getBlocks({ ...LONG_PAGE, all: true });

    expect(response.results).toEqual(fresh);
    expect(list).toHaveBeenCalled();
  });
});
