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

function makeHandler(
  shape: PageShape,
  useAll: boolean,
  options: Record<string, string> = {}
) {
  const api = new NotionAPIWrapper('test-token', '1');
  (api as unknown as { notion: unknown }).notion = sdkFor(shape);
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(exporter, api, new CardOption(options));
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

function convert(
  handler: BlockHandler,
  rules: ParserRules = new ParserRules()
): Promise<Deck[]> {
  return settled(
    handler.findFlashcards({
      parentType: 'page',
      topLevelId: PAGE.replaceAll('-', ''),
      rules,
      decks: [],
      parentName: '',
    })
  );
}

const cardCount = (decks: Deck[]) =>
  decks.reduce((sum, deck) => sum + deck.cards.length, 0);

describe('BlockHandler fetch failures outside a plain toggle deck', () => {
  it('counts a callout card whose answer timed out as not loaded, not as an empty answer', async () => {
    const { handler } = makeHandler(
      {
        tree: {
          [PAGE]: [
            block(
              'c-1',
              'callout',
              {
                rich_text: richText('What is ATP?'),
                icon: null,
                color: 'default',
              },
              true
            ),
          ],
        },
        failing: { 'c-1': timedOut },
      },
      true
    );
    const rules = new ParserRules();
    rules.setFlashcardTypes(['callout']);

    const decks = await convert(handler, rules);

    expect(cardCount(decks)).toBe(0);
    expect(handler.backFetchFailedCount).toBe(1);
    expect(handler.emptyBackCount).toBe(0);
    expect(handler.emptyDeckReason()).toBe('answers_not_loaded');
  });

  it('stops counting a failed answer once the heading rescue replaces the cards', async () => {
    const { handler } = makeHandler(
      {
        tree: {
          [PAGE]: [
            toggle('t-1', 'What is ATP?'),
            heading('h-1', 'Cells'),
            paragraph('p-1', 'Cells are the basic unit of life.'),
            heading('h-2', 'Tissues'),
            paragraph('p-2', 'Tissues are groups of similar cells.'),
            heading('h-3', 'Organs'),
            paragraph('p-3', 'Organs are groups of tissues.'),
          ],
        },
        failing: { 't-1': timedOut },
      },
      true
    );

    const decks = await convert(handler);

    expect(
      decks.flatMap((deck) => deck.cards.map((card) => card.name))
    ).toEqual(['Cells', 'Tissues', 'Organs']);
    expect(handler.inducedRule?.outcome).toBe('rescue_shipped');
    expect(handler.backFetchFailedCount).toBe(0);
  });
});
