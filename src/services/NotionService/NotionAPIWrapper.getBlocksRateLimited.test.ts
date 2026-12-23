import { vi } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

import NotionAPIWrapper from './NotionAPIWrapper';
import type { IBlocksCacheRepository } from '../../data_layer/BlocksCacheRepository';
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

const NOW = new Date('2026-07-10T12:00:00.000Z');
const EXPIRED = '2026-07-10T11:59:59.000Z';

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

const wholeList = (results: unknown[]) => ({
  ...listPage([], null),
  results,
});

const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, index) => BLOCK(`text-${index}`));

const TWO_WINDOWS_EXPIRED = [
  ...paragraphs(100),
  HOSTED('m', 'image', EXPIRED),
  HOSTED('n', 'image', EXPIRED),
];

describe('NotionAPIWrapper.getBlocks expired links while a conversion is rate-limited', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('uses the saved blocks after five refused refetches during a conversion', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { cache, rows } = storingCache();
    rows.set('long-page', wholeList(TWO_WINDOWS_EXPIRED));
    const { wrapper, list } = wrapperOverLongPage(cache);
    list.mockRejectedValue(makeApiError(APIErrorCode.RateLimited, 'slow down'));
    wrapper.inConversion = true;

    const pending = wrapper.getBlocks({ ...LONG_PAGE, all: true });
    await vi.runAllTimersAsync();
    const response = await pending;

    expect(response.results).toEqual(TWO_WINDOWS_EXPIRED);
    expect(list).toHaveBeenCalledTimes(5);
    expect(cache.save).not.toHaveBeenCalled();
  });
});
