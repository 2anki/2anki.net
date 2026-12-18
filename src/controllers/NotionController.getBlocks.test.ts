import { vi } from 'vitest';
import express from 'express';
import Knex from 'knex';
import type { ListBlockChildrenResponse } from '@notionhq/client/build/src/api-endpoints';

import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import NotionAPIWrapper from '../services/NotionService/NotionAPIWrapper';
import { BlocksCacheRepository } from '../data_layer/BlocksCacheRepository';

type BlocksRow = { payload?: unknown };

function parsePayloadLikePostgres(row: BlocksRow): BlocksRow {
  return typeof row?.payload === 'string'
    ? { ...row, payload: JSON.parse(row.payload) }
    : row;
}

const knex = Knex({
  client: 'better-sqlite3',
  connection: { filename: ':memory:' },
  useNullAsDefault: true,
  postProcessResponse: (result: BlocksRow | BlocksRow[]) =>
    Array.isArray(result)
      ? result.map(parsePayloadLikePostgres)
      : parsePayloadLikePostgres(result),
});

beforeAll(async () => {
  await knex.schema.createTable('blocks', (table) => {
    table.increments('id').primary();
    table.string('owner').notNullable();
    table.string('object_id').notNullable();
    table.json('payload').notNullable();
    table.integer('fetch').notNullable().defaultTo(0);
    table.timestamp('created_at').notNullable();
    table.timestamp('last_edited_time').notNullable();
    table.unique(['object_id', 'owner']);
  });
});

afterAll(() => knex.destroy());

afterEach(() => knex('blocks').del());

const OWNER = '7';
const PAGE_ID = 'occlusion-page';

const paragraph = (id: string) => ({
  object: 'block',
  id,
  type: 'paragraph',
  paragraph: { rich_text: [] },
});

const listOf = (ids: string[]) =>
  ({
    type: 'block',
    block: {},
    object: 'list',
    next_cursor: null,
    has_more: false,
    results: ids.map(paragraph),
  }) as unknown as ListBlockChildrenResponse;

function wrapperReadingNotion(notionNow: string[]) {
  const wrapper = new NotionAPIWrapper(
    'test-token',
    OWNER,
    new BlocksCacheRepository(knex)
  );
  const list = vi.fn(async () => listOf(notionNow));
  (
    wrapper as unknown as {
      notion: { blocks: { children: { list: unknown } } };
    }
  ).notion = { blocks: { children: { list } } };
  return { wrapper, list };
}

async function getBlocksAs(
  locals: Record<string, unknown>,
  wrapper: NotionAPIWrapper
) {
  const service = {
    getNotionAPI: vi.fn().mockResolvedValue(wrapper),
  } as unknown as NotionService;
  const controller = new NotionController(service);
  const json = vi.fn();
  const res = {
    locals: { owner: Number(OWNER), ...locals },
    json,
    status: vi.fn().mockReturnThis(),
    send: vi.fn(),
  } as unknown as express.Response;
  const req = { params: { id: PAGE_ID } } as unknown as express.Request;
  await controller.getBlocks(req, res);
  const body = json.mock.calls[0]?.[0] as { results: { id: string }[] };
  return body.results.map((block) => block.id);
}

describe('NotionController.getBlocks for the image occlusion drawer', () => {
  beforeEach(async () => {
    await new BlocksCacheRepository(knex).save({
      id: PAGE_ID,
      owner: OWNER,
      payload: listOf(['before-edit']),
      createdAt: '2026-01-01T00:00:00.000Z',
      lastEditedAt: '2026-01-02T00:00:00.000Z',
    });
  });

  it.each([
    ['subscriber', { subscriber: true }],
    ['lifetime', { patreon: true }],
  ])(
    'shows a %s the page as it is in Notion now, not the copy cached at their last conversion',
    async (_plan, locals) => {
      const { wrapper, list } = wrapperReadingNotion(['after-edit']);

      const ids = await getBlocksAs(locals, wrapper);

      expect(ids).toEqual(['after-edit']);
      expect(list).toHaveBeenCalledTimes(1);
    }
  );

  it('shows a free user the page as it is in Notion now', async () => {
    const { wrapper, list } = wrapperReadingNotion(['after-edit']);

    const ids = await getBlocksAs({}, wrapper);

    expect(ids).toEqual(['after-edit']);
    expect(list).toHaveBeenCalledTimes(1);
  });
});
