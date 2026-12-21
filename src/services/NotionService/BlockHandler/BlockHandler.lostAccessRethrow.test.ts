import fs from 'node:fs';
import { vi } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import {
  BlockObjectResponse,
  ListBlockChildrenResponse,
} from '@notionhq/client/build/src/api-endpoints';

import { setupTests } from '../../../test/configure-jest';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import CardOption from '../../../lib/parser/Settings/CardOption';
import BlockHandler from './BlockHandler';
import NotionAPIWrapper from '../NotionAPIWrapper';

const workspaceLocations: string[] = [];

beforeEach(() => setupTests());

afterEach(() => {
  vi.restoreAllMocks();
  for (const location of workspaceLocations.splice(0)) {
    fs.rmSync(location, { recursive: true, force: true });
  }
});

const ROOT_ID = '0f3c2b1a9d8e4f7a8b6c5d4e3f2a1b0c';

function notionError(code: APIErrorCode, status: number): APIResponseError {
  return new APIResponseError({
    code,
    message: 'Notion refused the request',
    status,
    rawBodyText: '',
    headers: {},
  } as unknown as ConstructorParameters<typeof APIResponseError>[0]);
}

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

function toggle(id: string, question: string): BlockObjectResponse {
  return {
    object: 'block',
    id,
    parent: { type: 'page_id', page_id: ROOT_ID },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: true,
    archived: false,
    in_trash: false,
    type: 'toggle',
    toggle: { rich_text: richText(question), color: 'default' },
  } as unknown as BlockObjectResponse;
}

function childPage(
  id: string,
  parentId: string,
  title: string
): BlockObjectResponse {
  return {
    object: 'block',
    id,
    parent: { type: 'block_id', block_id: parentId },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: false,
    archived: false,
    in_trash: false,
    type: 'child_page',
    child_page: { title },
  } as unknown as BlockObjectResponse;
}

function list(results: BlockObjectResponse[]): ListBlockChildrenResponse {
  return {
    object: 'list',
    results,
    next_cursor: null,
    has_more: false,
    type: 'block',
    block: {},
  } as unknown as ListBlockChildrenResponse;
}

const rootPage = {
  object: 'page',
  id: ROOT_ID,
  created_time: '',
  last_edited_time: '',
  properties: {},
};

function buildApi({
  getPage,
  blocks,
  failure,
  beforeFetch = () => {},
}: {
  getPage: ReturnType<typeof vi.fn>;
  blocks: Record<string, BlockObjectResponse[]>;
  failure: Error;
  beforeFetch?: (id: string) => void;
}): NotionAPIWrapper {
  const getBlocks = vi.fn(async ({ id }: { id: string }) => {
    beforeFetch(id);
    const children = blocks[id];
    if (children == null) {
      throw failure;
    }
    return list(children);
  });
  return {
    getPage,
    getBlocks,
    getTopLevelTags: vi.fn(async () => []),
    getPageTitle: vi.fn(async () => 'Study page'),
  } as unknown as NotionAPIWrapper;
}

function newHandler(
  api: NotionAPIWrapper,
  options: Record<string, string> = {}
): BlockHandler {
  const { location } = new Workspace(true, 'fs');
  workspaceLocations.push(location);
  const exporter = new CustomExporter('', location);
  return new BlockHandler(exporter, api, new CardOption(options));
}

function convert(
  api: NotionAPIWrapper,
  handler = newHandler(api)
): Promise<{ cards: { back: string }[] }[]> {
  return handler.findFlashcards({
    parentType: 'page',
    topLevelId: ROOT_ID,
    rules: new ParserRules(),
    decks: [],
    parentName: '',
  });
}

function lostAfterFirstRead(error: APIResponseError) {
  return vi.fn().mockResolvedValueOnce(rootPage).mockRejectedValue(error);
}

describe('BlockHandler back side render when the page is confirmed lost', () => {
  const RETRY_LOG =
    'Back side render failed for block chapter, retrying with fresh block content';

  it('fails the conversion without rendering the back again when the first render finds the page lost', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const api = buildApi({
      getPage: lostAfterFirstRead(pageError),
      blocks: {
        [ROOT_ID]: [toggle('chapter', 'Chapter 1')],
        chapter: [toggle('nested', 'What is recall?')],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(infoSpy).not.toHaveBeenCalledWith(RETRY_LOG);
    const chapterFetches = vi
      .mocked(api.getBlocks)
      .mock.calls.filter(([request]) => request.id === 'chapter');
    expect(chapterFetches).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Back side media unrecoverable'),
      expect.anything()
    );
  });

  it('fails the conversion without a placeholder when the page is lost only on the render retry', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const rootReads = lostAfterFirstRead(pageError);
    const subPageReads = vi
      .fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue({ object: 'page', id: 'sub-page', properties: {} });
    const api = buildApi({
      getPage: vi.fn((id: string) =>
        id === ROOT_ID ? rootReads() : subPageReads()
      ),
      blocks: {
        [ROOT_ID]: [toggle('chapter', 'Chapter 1')],
        chapter: [
          childPage('sub-page', 'chapter', 'Sub page'),
          toggle('nested', 'What is recall?'),
        ],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(infoSpy).toHaveBeenCalledWith(RETRY_LOG);
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Back side media unrecoverable'),
      expect.anything()
    );
  });
});
