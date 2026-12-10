import { vi } from 'vitest';
import {
  APIErrorCode,
  APIResponseError,
  RequestTimeoutError,
  UnknownHTTPResponseError,
} from '@notionhq/client';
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
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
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

function bulletedItem(id: string, text: string): BlockObjectResponse {
  return {
    object: 'block',
    id,
    parent: { type: 'block_id', block_id: 'toggle' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: true,
    archived: false,
    in_trash: false,
    type: 'bulleted_list_item',
    bulleted_list_item: { rich_text: richText(text), color: 'default' },
  } as unknown as BlockObjectResponse;
}

function childPage(id: string, title: string): BlockObjectResponse {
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
    type: 'child_page',
    child_page: { title },
  } as unknown as BlockObjectResponse;
}

function callout(id: string, text: string): BlockObjectResponse {
  return {
    object: 'block',
    id,
    parent: { type: 'block_id', block_id: 'toggle' },
    created_time: '',
    last_edited_time: '',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: true,
    archived: false,
    in_trash: false,
    type: 'callout',
    callout: { rich_text: richText(text), color: 'default', icon: null },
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

function pageLostAfterFirstRead(error: APIResponseError) {
  return vi.fn().mockResolvedValueOnce(rootPage).mockRejectedValue(error);
}

function walkCheckErrorsOnce(error: Error) {
  return vi
    .fn()
    .mockResolvedValueOnce(rootPage)
    .mockRejectedValueOnce(error)
    .mockResolvedValue(rootPage);
}

function rateLimitedAfterRetries(): APIResponseError {
  return notionError(APIErrorCode.RateLimited, 429);
}

function newHandler(
  api: NotionAPIWrapper,
  options: Record<string, string> = {}
): BlockHandler {
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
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
      error: 'APIResponseError',
      code: APIErrorCode.ObjectNotFound,
      status: 404,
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
    const pageError = notionError(code, status);
    const api = buildApi({
      getPage: pageLostAfterFirstRead(pageError),
      blocks: { [ROOT_ID]: twoToggles[ROOT_ID] },
      failure: notionError(code, status),
    });

    await expect(convert(api)).rejects.toBe(pageError);
  });

  it('fails the conversion when the page is lost under a toggle nested inside a card', async () => {
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const api = buildApi({
      getPage: pageLostAfterFirstRead(pageError),
      blocks: {
        [ROOT_ID]: [toggle('chapter', 'Chapter 1')],
        chapter: [toggle('nested', 'What is recall?')],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
  });

  it('fails the conversion when the page is lost while a card back is rendered again after a first failure', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const rootReads = pageLostAfterFirstRead(pageError);
    const subPageReads = vi
      .fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValue({ object: 'page', id: 'sub-page', properties: {} });
    const getPage = vi.fn((id: string) =>
      id === ROOT_ID ? rootReads() : subPageReads()
    );
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [toggle('chapter', 'Chapter 1')],
        chapter: [
          childPage('sub-page', 'Sub page'),
          toggle('nested', 'What is recall?'),
        ],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(infoSpy).toHaveBeenCalledWith(
      'Back side render failed for block chapter, retrying with fresh block content'
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Back side media unrecoverable'),
      expect.anything()
    );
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

  it('keeps the other cards when the page check answers something other than lost access and the end check passes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getPage = walkCheckErrorsOnce(
      notionError(APIErrorCode.ValidationError, 400)
    );
    const api = buildApi({
      getPage,
      blocks: twoToggles,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage.mock.calls).toEqual([[ROOT_ID], [ROOT_ID], [ROOT_ID]]);
  });

  it.each([
    ['is rate-limited past the retries', rateLimitedAfterRetries],
    ['times out', () => new RequestTimeoutError()],
  ])(
    'fails the conversion when access is lost and the last failing card page check %s',
    async (_label, buildWalkCheckError) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
      const getPage = vi
        .fn()
        .mockResolvedValueOnce(rootPage)
        .mockRejectedValueOnce(buildWalkCheckError())
        .mockRejectedValue(pageError);
      const api = buildApi({
        getPage,
        blocks: twoToggles,
        failure: notionError(APIErrorCode.ObjectNotFound, 404),
      });

      await expect(convert(api)).rejects.toBe(pageError);
      expect(getPage).toHaveBeenCalledTimes(3);
    }
  );

  it('delivers the deck when the page check during the walk is rate-limited and the end check finds the page still shared', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getPage = walkCheckErrorsOnce(rateLimitedAfterRetries());
    const api = buildApi({
      getPage,
      blocks: twoToggles,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      'Notion rate-limits it',
      notionError(APIErrorCode.RateLimited, 429),
      'APIResponseError',
      429,
    ],
    [
      'the network fails',
      new TypeError('fetch failed'),
      'TypeError',
      undefined,
    ],
  ])(
    'logs one line with the error class and status when the page check fails because %s',
    async (_label, pageError, errorClass, status) => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const api = buildApi({
        getPage: walkCheckErrorsOnce(pageError),
        blocks: twoToggles,
        failure: notionError(APIErrorCode.ObjectNotFound, 404),
      });

      await convert(api);

      const checkLines = warnSpy.mock.calls.filter(
        ([line]) => line === '[notion] page access check failed'
      );
      expect(checkLines).toEqual([
        ['[notion] page access check failed', { error: errorClass, status }],
      ]);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(ROOT_ID);
      expect(errorSpy).not.toHaveBeenCalled();
    }
  );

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
      error: 'APIResponseError',
      code: APIErrorCode.ObjectNotFound,
      status: 404,
    });
  });

  it.each([
    [
      'an unknown HTTP response',
      () =>
        new UnknownHTTPResponseError({
          status: 502,
          message: 'Bad gateway',
          headers: {},
          rawBodyText: '<html>',
        } as unknown as ConstructorParameters<
          typeof UnknownHTTPResponseError
        >[0]),
      {
        error: 'UnknownHTTPResponseError',
        code: 'notionhq_client_response_error',
        status: 502,
      },
    ],
    [
      'a request timeout',
      () => new RequestTimeoutError(),
      {
        error: 'RequestTimeoutError',
        code: 'notionhq_client_request_timeout',
        status: undefined,
      },
    ],
  ])(
    'logs a back side that fails with %s as one line with class, code and status',
    async (_label, buildFailure, expected) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const getPage = vi.fn().mockResolvedValue(rootPage);
      const api = buildApi({
        getPage,
        blocks: twoToggles,
        failure: buildFailure(),
      });

      await convert(api);

      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith('[notion] back side fetch failed', {
        blockId: 'toggle-gone',
        ...expected,
      });
      expect(getPage.mock.calls).toEqual([[ROOT_ID]]);
    }
  );
});

describe('BlockHandler page access check within one conversion', () => {
  const manyGone = {
    [ROOT_ID]: [
      toggle('toggle-readable', 'What is recall?'),
      toggle('gone-1', 'Gone 1'),
      toggle('gone-2', 'Gone 2'),
      toggle('gone-3', 'Gone 3'),
      toggle('gone-4', 'Gone 4'),
    ],
    'toggle-readable': [paragraph('answer-1', 'Retrieving from memory')],
  };

  it('checks the page once during the walk and once at the end when many back sides fail on a page that is still shared', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({
      getPage,
      blocks: manyGone,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    const decks = await convert(api);

    expect(backs(decks)).toContainEqual(
      expect.stringContaining('Retrieving from memory')
    );
    expect(getPage.mock.calls).toEqual([[ROOT_ID], [ROOT_ID], [ROOT_ID]]);
  });

  it('fails the conversion when access is lost after a passed check and a later back side fails inside the 30 seconds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(pageError);
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [
          toggle('toggle-readable', 'What is recall?'),
          toggle('deleted-toggle', 'Deleted'),
          toggle('lost-toggle', 'Lost'),
        ],
        'toggle-readable': twoToggles['toggle-readable'],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(getPage).toHaveBeenCalledTimes(3);
  });

  it('fails the conversion when the failure remembered on a passed check happens inside a plain-text callout', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(pageError);
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [
          toggle('toggle-readable', 'What is recall?'),
          toggle('deleted-toggle', 'Deleted'),
          toggle('question', 'What is spacing?'),
        ],
        'toggle-readable': twoToggles['toggle-readable'],
        question: [callout('lost-callout', 'Remember')],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(
      convert(api, newHandler(api, { paragraph: 'true' }))
    ).rejects.toBe(pageError);
    expect(getPage).toHaveBeenCalledTimes(3);
  });

  it('does not check the page again at the end when no failure was skipped on a passed check', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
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

  it('shares one page check between back sides that fail at the same time, and fails at the end when access is gone after that check', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(rootPage), 20))
      )
      .mockRejectedValue(pageError);
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [toggle('question', 'What is spacing?')],
        question: [
          bulletedItem('item-1', 'First'),
          bulletedItem('item-2', 'Second'),
          bulletedItem('item-3', 'Third'),
        ],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(getPage.mock.calls).toEqual([[ROOT_ID], [ROOT_ID], [ROOT_ID]]);
  });

  it('fails the conversion when the parallel page check finds access lost', async () => {
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockImplementation(
        () =>
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(pageError), 20)
          )
      );
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [toggle('question', 'What is spacing?')],
        question: [
          bulletedItem('item-1', 'First'),
          bulletedItem('item-2', 'Second'),
        ],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(getPage).toHaveBeenCalledTimes(2);
  });

  it('checks the page again after 30 seconds and fails the conversion when access is gone by then', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
    const pageError = notionError(APIErrorCode.ObjectNotFound, 404);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(pageError);
    const fetched: string[] = [];
    const api = buildApi({
      getPage,
      blocks: manyGone,
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
      beforeFetch: (id) => {
        fetched.push(id);
        if (id === 'gone-3') {
          vi.setSystemTime(new Date('2026-12-09T10:00:31Z'));
        }
      },
    });

    await expect(convert(api)).rejects.toBe(pageError);
    expect(getPage).toHaveBeenCalledTimes(3);
    expect(fetched).toContain('gone-3');
    expect(fetched).not.toContain('gone-4');
  });

  it('fails the conversion when the end check after a skipped failure cannot confirm access', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rateLimited = notionError(APIErrorCode.RateLimited, 429);
    const getPage = vi
      .fn()
      .mockResolvedValueOnce(rootPage)
      .mockResolvedValueOnce(rootPage)
      .mockRejectedValue(rateLimited);
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [
          toggle('toggle-readable', 'What is recall?'),
          toggle('deleted-toggle', 'Deleted'),
          toggle('lost-toggle', 'Lost'),
        ],
        'toggle-readable': twoToggles['toggle-readable'],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });

    await expect(convert(api)).rejects.toBe(rateLimited);
    expect(getPage).toHaveBeenCalledTimes(3);
    expect(warnSpy).toHaveBeenCalledWith('[notion] page access check failed', {
      error: 'APIResponseError',
      status: 429,
    });
  });

  it('does not check the page for a back side read after the conversion finished', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getPage = vi.fn().mockResolvedValue(rootPage);
    const api = buildApi({
      getPage,
      blocks: {
        [ROOT_ID]: [toggle('toggle-readable', 'What is recall?')],
        'toggle-readable': twoToggles['toggle-readable'],
      },
      failure: notionError(APIErrorCode.ObjectNotFound, 404),
    });
    const handler = newHandler(api);
    await convert(api, handler);

    const back = await handler.getBackSide(toggle('later', 'Later'), false);

    expect(back).toBeNull();
    expect(getPage.mock.calls).toEqual([[ROOT_ID]]);
  });
});
