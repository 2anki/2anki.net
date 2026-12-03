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

beforeEach(() => setupTests());
afterEach(() => vi.restoreAllMocks());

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

function paragraph(id: string, text: string): BlockObjectResponse {
  return {
    object: 'block',
    id,
    parent: { type: 'block_id', block_id: 'toggle' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: false,
    archived: false,
    in_trash: false,
    type: 'paragraph',
    paragraph: { rich_text: richText(text), color: 'default' },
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

const twoToggles = {
  [ROOT_ID]: [
    toggle('toggle-readable', 'What is recall?'),
    toggle('toggle-gone', 'What is spacing?'),
  ],
  'toggle-readable': [paragraph('answer-1', 'Retrieving from memory')],
};

function buildApi({
  getPage,
  blocks,
  failure,
}: {
  getPage: ReturnType<typeof vi.fn>;
  blocks: Record<string, BlockObjectResponse[]>;
  failure: Error;
}): NotionAPIWrapper {
  const getBlocks = vi.fn(async ({ id }: { id: string }) => {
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

function pageLostAfterFirstRead(error: APIResponseError) {
  return vi.fn().mockResolvedValueOnce(rootPage).mockRejectedValue(error);
}

function convert(
  api: NotionAPIWrapper
): Promise<{ cards: { back: string }[] }[]> {
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(exporter, api, new CardOption({}));
  return handler.findFlashcards({
    parentType: 'page',
    topLevelId: ROOT_ID,
    rules: new ParserRules(),
    decks: [],
    parentName: '',
  });
}

function backs(decks: { cards: { back: string }[] }[]): string[] {
  return decks.flatMap((deck) => deck.cards).map((card) => card.back);
}

describe('BlockHandler back-side preview outside a conversion', () => {
  it('returns no back without a page check when Notion says the block is not found', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getPage = vi.fn();
    const api = buildApi({
      getPage,
      blocks: {},
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });
    const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
    const handler = new BlockHandler(exporter, api, new CardOption({}));

    const back = await handler.getBackSide(
      toggle('preview', 'Question'),
      false
    );

    expect(back).toBeNull();
    expect(getPage).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith('[notion] back side fetch failed', {
      blockId: 'preview',
      code: APIErrorCode.ObjectNotFound,
    });
  });
});

describe('BlockHandler when Notion stops answering for a page mid-conversion', () => {
  it.each([
    ['not found, when the page is unshared', APIErrorCode.ObjectNotFound, 404],
    [
      'unauthorized, when the connection is revoked',
      APIErrorCode.Unauthorized,
      401,
    ],
  ])('fails the conversion as %s', async (_label, code, status) => {
    const error = notionError(code, status);
    const api = buildApi({
      getPage: pageLostAfterFirstRead(error),
      blocks: { [ROOT_ID]: twoToggles[ROOT_ID] },
      failure: error,
    });

    await expect(convert(api)).rejects.toBe(error);
  });

  it('fails the conversion when the page is lost under a toggle nested inside a card', async () => {
    const notFound = notionError(APIErrorCode.ObjectNotFound, 404);
    const api = buildApi({
      getPage: pageLostAfterFirstRead(notFound),
      blocks: {
        [ROOT_ID]: [toggle('chapter', 'Chapter 1')],
        chapter: [toggle('nested', 'What is recall?')],
      },
      failure: notFound,
    });

    await expect(convert(api)).rejects.toBe(notFound);
  });

  it('keeps the other cards when one toggle is gone but the page is still shared', async () => {
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({
      getPage,
      blocks: twoToggles,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage.mock.calls).toEqual([[ROOT_ID], [ROOT_ID]]);
  });

  it('keeps the other cards when the page check answers something other than lost access', async () => {
    const api = buildApi({
      getPage: pageLostAfterFirstRead(
        notionError(APIErrorCode.ValidationError, 400)
      ),
      blocks: twoToggles,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
  });

  it('does not check the page when a back side fails for a reason other than Notion access, and logs the full error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const socketError = new Error('socket hang up');
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({ getPage, blocks: twoToggles, failure: socketError });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage.mock.calls).toEqual([[ROOT_ID]]);
    expect(errorSpy).toHaveBeenCalledWith(socketError);
  });

  it('logs a failed Notion back side as one line with the Notion code', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = buildApi({
      getPage: vi.fn().mockResolvedValue(rootPage),
      blocks: twoToggles,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await convert(api);

    expect(errorSpy).not.toHaveBeenCalledWith(expect.any(APIResponseError));
    expect(warnSpy).toHaveBeenCalledWith('[notion] back side fetch failed', {
      blockId: 'toggle-gone',
      code: APIErrorCode.ObjectNotFound,
    });
  });
});
