import { vi } from 'vitest';
import { APIResponseError } from '@notionhq/client';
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

describe('BlockHandler blank answers of both kinds on one page', () => {
  it('names blank answers when one blank toggle reads an unshared synced source and another is plainly empty', async () => {
    const { handler, api } = makeHandler(
      {
        tree: {
          [PAGE]: [
            toggle('t-1', 'What is ATP?'),
            toggle('t-2', 'What is DNA?'),
          ],
          't-1': [syncedCopyOf('s-1', SYNCED_SOURCE)],
          't-2': [],
        },
        failing: { [SYNCED_SOURCE]: notShared },
      },
      true
    );

    const decks = await convert(handler);

    expect(cardCount(decks)).toBe(0);
    expect(api.forbiddenBlockCount).toBeGreaterThan(0);
    expect(handler.emptyBackCount).toBe(2);
    expect(handler.emptyDeckReason()).toBe('empty_answers');
  });
});
