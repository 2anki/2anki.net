import { vi } from 'vitest';
import { APIErrorCode } from '@notionhq/client';
import type { BlockObjectResponse } from '@notionhq/client/build/src/api-endpoints';

import { setupTests } from '../../../test/configure-jest';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import ParserRules from '../../../lib/parser/ParserRules';
import Workspace from '../../../lib/parser/WorkSpace';
import CardOption from '../../../lib/parser/Settings/CardOption';
import BlockHandler from './BlockHandler';
import NotionAPIWrapper from '../NotionAPIWrapper';

const ROOT_ID = '0f3c2b1a-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const LIMITED_ID = '22222222-2222-4222-8222-222222222222';
const TEN_MINUTES_MS = 600_000;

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

function block(
  id: string,
  type: string,
  content: Record<string, unknown>,
  hasChildren: boolean
) {
  return {
    object: 'block',
    id,
    parent: { type: 'page_id', page_id: ROOT_ID },
    created_time: '2026-01-01T00:00:00.000Z',
    last_edited_time: '2026-01-01T00:00:00.000Z',
    created_by: { object: 'user', id: 'u' },
    last_edited_by: { object: 'user', id: 'u' },
    has_children: hasChildren,
    archived: false,
    in_trash: false,
    type,
    [type]: content,
  };
}

function textBlock(id: string, type: string, text: string, children = true) {
  return block(
    id,
    type,
    {
      rich_text: richText(text),
      color: 'default',
      ...(type.startsWith('heading') ? { is_toggleable: true } : {}),
    },
    children
  );
}

const answer = textBlock(
  '44444444-4444-4444-8444-444444444444',
  'paragraph',
  'Retrieving from memory',
  false
);

function json(body: unknown, status = 200, headers = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function rateLimited(retryAfterSeconds: number): Response {
  return json(
    { object: 'error', status: 429, code: 'rate_limited', message: 'slow' },
    429,
    { 'retry-after': String(retryAfterSeconds) }
  );
}

function compact(id: string): string {
  return id.replaceAll('-', '');
}

function list(results: unknown[], nextCursor: string | null) {
  return {
    object: 'list',
    results,
    next_cursor: nextCursor,
    has_more: nextCursor != null,
    type: 'block',
    block: {},
  };
}

describe('BlockHandler when Notion rate-limits a later window of a paying conversion', () => {
  beforeEach(() => {
    setupTests();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fails instead of shipping a toggle with only its first window', async () => {
    let refused = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        const id = compact(/blocks\/([^/]+)\/children/.exec(url)?.[1] ?? '');
        if (id === compact(ROOT_ID)) {
          return json(
            list([textBlock(LIMITED_ID, 'toggle', 'What is spacing?')], null)
          );
        }
        if (id === compact(LIMITED_ID)) {
          if (url.includes('start_cursor')) {
            refused += 1;
            return rateLimited(45);
          }
          return json(list([answer], 'cursor-page-2'));
        }
        return json({ object: 'page', id: ROOT_ID, properties: {} });
      })
    );
    const handler = new BlockHandler(
      new CustomExporter('', new Workspace(true, 'fs').location),
      new NotionAPIWrapper('test-token', '1'),
      new CardOption({})
    );
    handler.useAll = true;

    const settled = Promise.allSettled([
      handler.findFlashcards({
        parentType: 'page',
        topLevelId: ROOT_ID,
        rules: new ParserRules(),
        decks: [],
        parentName: '',
      }),
    ]);
    await vi.advanceTimersByTimeAsync(TEN_MINUTES_MS);
    const [result] = await settled;

    expect(result).toMatchObject({
      status: 'rejected',
      reason: { code: APIErrorCode.RateLimited, status: 429 },
    });
    expect(refused).toBe(5);
  });
});
