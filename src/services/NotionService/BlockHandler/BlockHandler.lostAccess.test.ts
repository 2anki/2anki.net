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

const ROOT_ID = 'root-page';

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

function buildApi({
  getPage,
  readableToggle,
  failingToggleError,
}: {
  getPage: ReturnType<typeof vi.fn>;
  readableToggle: boolean;
  failingToggleError: Error;
}): NotionAPIWrapper {
  const getBlocks = vi.fn(async ({ id }: { id: string }) => {
    if (id === ROOT_ID) {
      return list([
        toggle('toggle-readable', 'What is recall?'),
        toggle('toggle-gone', 'What is spacing?'),
      ]);
    }
    if (id === 'toggle-readable' && readableToggle) {
      return list([paragraph('answer-1', 'Retrieving from memory')]);
    }
    throw failingToggleError;
  });
  return {
    getPage,
    getBlocks,
    getTopLevelTags: vi.fn(async () => []),
    getPageTitle: vi.fn(async () => 'Study page'),
  } as unknown as NotionAPIWrapper;
}

function convert(api: NotionAPIWrapper): Promise<unknown> {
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

describe('BlockHandler when Notion stops answering for a page mid-conversion', () => {
  it('fails the conversion with Notion not-found when the page itself is gone', async () => {
    const notFound = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(notFound);
    const api = buildApi({
      getPage,
      readableToggle: false,
      failingToggleError: notFound,
    });

    await expect(convert(api)).rejects.toMatchObject({
      code: APIErrorCode.ObjectNotFound,
    });
  });

  it('fails the conversion as unauthorized when the connection is revoked', async () => {
    const unauthorized = notionError(APIErrorCode.Unauthorized, 401);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(unauthorized);
    const api = buildApi({
      getPage,
      readableToggle: false,
      failingToggleError: unauthorized,
    });

    await expect(convert(api)).rejects.toMatchObject({
      code: APIErrorCode.Unauthorized,
    });
  });

  it('keeps the other cards when one toggle is gone but the page is still shared', async () => {
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({
      getPage,
      readableToggle: true,
      failingToggleError: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = (await convert(api)) as {
      cards: { name: string; back: string }[];
    }[];

    const cards = decks.flatMap((deck) => deck.cards);
    expect(cards.map((card) => card.back)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage.mock.calls).toEqual([[ROOT_ID], [ROOT_ID]]);
  });

  it('keeps the other cards when the page check answers something other than lost access', async () => {
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(notionError(APIErrorCode.ValidationError, 400));
    const api = buildApi({
      getPage,
      readableToggle: true,
      failingToggleError: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = (await convert(api)) as { cards: { back: string }[] }[];

    expect(
      decks.flatMap((deck) => deck.cards).map((card) => card.back)
    ).toContainEqual(expect.stringContaining('Retrieving from memory'));
  });

  it('does not check the page when a back side fails for a reason other than Notion access', async () => {
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({
      getPage,
      readableToggle: true,
      failingToggleError: new Error('socket hang up'),
    });

    const decks = (await convert(api)) as { cards: { back: string }[] }[];

    expect(
      decks.flatMap((deck) => deck.cards).map((card) => card.back)
    ).toContainEqual(expect.stringContaining('Retrieving from memory'));
    expect(getPage.mock.calls).toEqual([[ROOT_ID]]);
  });

  it('logs a failed back side as one line with the Notion code', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = buildApi({
      getPage: vi.fn().mockResolvedValue(rootPage),
      readableToggle: true,
      failingToggleError: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await convert(api);

    expect(errorSpy).not.toHaveBeenCalledWith(expect.any(APIResponseError));
    expect(warnSpy).toHaveBeenCalledWith('[notion] back side fetch failed', {
      blockId: 'toggle-gone',
      code: APIErrorCode.ObjectNotFound,
    });
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
