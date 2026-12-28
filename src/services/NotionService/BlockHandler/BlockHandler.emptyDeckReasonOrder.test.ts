import { vi } from 'vitest';
import { APIResponseError, RequestTimeoutError } from '@notionhq/client';
import BlockHandler from './BlockHandler';
import CardOption from '../../../lib/parser/Settings/CardOption';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import Deck from '../../../lib/parser/Deck';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { setupTests } from '../../../test/configure-jest';

const PAGE = '11111111-1111-4111-8111-111111111111';
const SYNCED_SOURCE = '33333333-3333-4333-8333-333333333333';
const EDITED = '2026-11-01T00:00:00.000Z';

type FakeBlock = Record<string, unknown> & { id: string };

interface PageShape {
  tree: Record<string, FakeBlock[]>;
  failing?: Record<string, () => Error>;
  pagedTop?: boolean;
}

beforeEach(() => {
  setupTests();
  vi.useFakeTimers({ toFake: ['setTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

function richText(text: string) {
  return [
    {
      type: 'text' as const,
      text: { content: text, link: null },
      annotations: {
        bold: false,
        italic: false,
        strikethrough: false,
        underline: false,
        code: false,
        color: 'default' as const,
      },
      plain_text: text,
      href: null,
    },
  ];
}

function block(
  id: string,
  type: string,
  body: Record<string, unknown>,
  hasChildren = false
): FakeBlock {
  return {
    object: 'block',
    id,
    created_time: EDITED,
    last_edited_time: EDITED,
    has_children: hasChildren,
    archived: false,
    in_trash: false,
    parent: { type: 'page_id', page_id: PAGE },
    type,
    [type]: body,
  };
}

const toggle = (id: string, front: string) =>
  block(id, 'toggle', { rich_text: richText(front), color: 'default' }, true);
const paragraph = (id: string, text: string) =>
  block(id, 'paragraph', { rich_text: richText(text), color: 'default' });
const heading = (id: string, text: string) =>
  block(id, 'heading_2', {
    rich_text: richText(text),
    color: 'default',
    is_toggleable: false,
  });
const syncedCopyOf = (id: string, sourceId: string) =>
  block(
    id,
    'synced_block',
    { synced_from: { type: 'block_id', block_id: sourceId } },
    true
  );

function apiError(status: number, code: string) {
  return new APIResponseError({
    code: code as never,
    status,
    message: `synthetic ${code}`,
    headers: {} as never,
    rawBodyText: '{}',
    additional_data: undefined,
    request_id: undefined,
  });
}

const notShared = () => apiError(403, 'restricted_resource');
const timedOut = () => new RequestTimeoutError();

const sameId = (a: string, b: string) =>
  a.replaceAll('-', '') === b.replaceAll('-', '');

function listResult(results: FakeBlock[], nextCursor: string | null) {
  return {
    object: 'list',
    type: 'block',
    block: {},
    results,
    next_cursor: nextCursor,
    has_more: nextCursor != null,
  };
}

function sdkFor(shape: PageShape) {
  const childrenOf = (blockId: string, startCursor?: string) => {
    const failure = Object.entries(shape.failing ?? {}).find(([id]) =>
      sameId(id, blockId)
    );
    if (failure != null) {
      throw failure[1]();
    }
    const entry = Object.entries(shape.tree).find(([id]) =>
      sameId(id, blockId)
    );
    const all = structuredClone(entry?.[1] ?? []);
    if (shape.pagedTop && sameId(blockId, PAGE)) {
      return startCursor == null
        ? listResult(all.slice(0, 100), 'second-window')
        : listResult(all.slice(100), null);
    }
    return listResult(all, null);
  };
  return {
    pages: {
      retrieve: vi.fn(async ({ page_id }: { page_id: string }) => {
        if (!sameId(page_id, PAGE)) {
          throw notShared();
        }
        return {
          object: 'page',
          id: PAGE,
          created_time: EDITED,
          last_edited_time: EDITED,
          url: `https://www.notion.so/${PAGE.replaceAll('-', '')}`,
          icon: null,
          properties: {
            title: { id: 'title', type: 'title', title: richText('Parent') },
          },
        };
      }),
    },
    blocks: {
      retrieve: vi.fn(async () => {
        throw notShared();
      }),
      children: {
        list: vi.fn(async (args: { block_id: string; start_cursor?: string }) =>
          childrenOf(args.block_id, args.start_cursor)
        ),
      },
    },
  };
}

function makeHandler(shape: PageShape, useAll: boolean) {
  const api = new NotionAPIWrapper('test-token', '1');
  (api as unknown as { notion: unknown }).notion = sdkFor(shape);
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(exporter, api, new CardOption({}));
  handler.useAll = useAll;
  return { handler, api };
}

async function settled<T>(work: Promise<T>): Promise<T> {
  let finished = false;
  const tracked = work.finally(() => {
    finished = true;
  });
  tracked.catch(() => undefined);
  while (!finished) {
    await vi.advanceTimersByTimeAsync(1000);
  }
  return tracked;
}

function convert(handler: BlockHandler): Promise<Deck[]> {
  return settled(
    handler.findFlashcards({
      parentType: 'page',
      topLevelId: PAGE.replaceAll('-', ''),
      rules: new ParserRules(),
      decks: [],
      parentName: '',
    })
  );
}

const cardCount = (decks: Deck[]) =>
  decks.reduce((sum, deck) => sum + deck.cards.length, 0);

function overTheBlockLimit(leadingBlocks: FakeBlock[]): PageShape {
  const blocks: FakeBlock[] = [...leadingBlocks];
  for (let line = blocks.length; line < 101; line += 1) {
    blocks.push(paragraph(`p-${line}`, `Line ${line}`));
  }
  blocks.push(toggle('t-late', 'What is RNA?'));
  return {
    tree: { [PAGE]: blocks, 't-late': [paragraph('a-late', 'Messenger')] },
    pagedTop: true,
  };
}

describe('BlockHandler empty deck reason when several causes apply', () => {
  it('names blank answers, not the block limit, on a free page whose first window holds blank toggles', async () => {
    const { handler } = makeHandler(
      overTheBlockLimit([
        toggle('t-1', 'What is ATP?'),
        toggle('t-2', 'What is DNA?'),
      ]),
      false
    );

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(handler.truncation).toBeDefined();
    expect(handler.emptyBackCount).toBe(2);
    expect(handler.emptyDeckReason()).toBe('empty_answers');
  });

  it('names blank answers, not sharing, when blank toggles sit beside a block the connection cannot read', async () => {
    const { handler, api } = makeHandler(
      {
        tree: {
          [PAGE]: [
            toggle('t-1', 'What is ATP?'),
            syncedCopyOf('s-1', SYNCED_SOURCE),
          ],
        },
        failing: { [SYNCED_SOURCE]: notShared },
      },
      true
    );

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(api.forbiddenBlockCount).toBeGreaterThan(0);
    expect(handler.emptyBackCount).toBe(1);
    expect(handler.emptyDeckReason()).toBe('empty_answers');
  });

  it('names answers that did not load over blank answers when both apply', async () => {
    const { handler } = makeHandler(
      {
        tree: {
          [PAGE]: [
            toggle('t-1', 'What is ATP?'),
            toggle('t-2', 'What is DNA?'),
          ],
        },
        failing: { 't-1': timedOut },
      },
      true
    );

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(handler.backFetchFailedCount).toBe(1);
    expect(handler.emptyBackCount).toBe(1);
    expect(handler.emptyDeckReason()).toBe('answers_not_loaded');
  });

  it('still names the block limit on a free page with no blank answers', async () => {
    const { handler } = makeHandler(overTheBlockLimit([]), false);

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(handler.emptyBackCount).toBe(0);
    expect(handler.emptyDeckReason()).toBe('truncated');
  });

  it('still names sharing when an unreadable block leaves no blank answers', async () => {
    const { handler, api } = makeHandler(
      {
        tree: {
          [PAGE]: [heading('h-1', 'Notes'), syncedCopyOf('s-1', SYNCED_SOURCE)],
        },
        failing: { [SYNCED_SOURCE]: notShared },
      },
      true
    );

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(api.forbiddenBlockCount).toBeGreaterThan(0);
    expect(handler.emptyBackCount).toBe(0);
    expect(handler.emptyDeckReason()).toBe('not_shared');
  });
});
