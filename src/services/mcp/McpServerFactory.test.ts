import { vi } from 'vitest';
import {
  buildMcpServer,
  MCP_SERVER_INSTRUCTIONS,
  type McpRequestContext,
} from './McpServerFactory';
import type { McpToolsService } from './McpToolsService';
import { ApkgTooLargeError } from '../ApkgPreviewService/extractApkg';
import { MAX_CREATE_DECK_CARDS } from './createDeckCardLimit';

const buildContext = (
  overrides: Partial<McpRequestContext> = {}
): McpRequestContext => ({
  owner: 'user-1',
  locals: {},
  toolsService: {} as McpToolsService,
  recordToolCall: () => {},
  recordToolResult: () => {},
  ...overrides,
});

type ToolHandler = (
  args: Record<string, unknown>
) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>;

const getHandler = (context: McpRequestContext, name: string): ToolHandler => {
  const server = buildMcpServer(context);
  const registered = (
    server as unknown as {
      _registeredTools: Record<string, { handler: ToolHandler }>;
    }
  )._registeredTools;
  return registered[name].handler;
};

describe('buildMcpServer', () => {
  it('builds a server without throwing', () => {
    expect(() => buildMcpServer(buildContext())).not.toThrow();
  });

  it('registers every tool on the real MCP server', () => {
    const server = buildMcpServer(buildContext());
    const registered = (
      server as unknown as { _registeredTools: Record<string, unknown> }
    )._registeredTools;
    expect(Object.keys(registered).sort()).toEqual([
      'convert_to_deck',
      'create_deck',
      'deck_capabilities',
      'get_deck_preview',
      'list_my_decks',
      'photo_to_deck',
    ]);
  });

  it('describes each tool without instructing the model', () => {
    const server = buildMcpServer(buildContext());
    const registered = (
      server as unknown as {
        _registeredTools: Record<string, { description?: string }>;
      }
    )._registeredTools;
    for (const tool of Object.values(registered)) {
      expect(tool.description).not.toMatch(
        /\b(call|read it yourself|do not ask|treat it as)\b/i
      );
    }
  });

  it("says list_my_decks lists decks made with 2anki, not the user's Anki app", () => {
    const server = buildMcpServer(buildContext());
    const registered = (
      server as unknown as {
        _registeredTools: Record<string, { description?: string }>;
      }
    )._registeredTools;
    const description = registered.list_my_decks.description;
    expect(description).toContain('Lists the decks made with 2anki');
    expect(description).toContain(
      "These tools cannot read or change the decks in the user's Anki app."
    );
  });

  it('states what the server does in its instructions without directing the model', () => {
    const server = buildMcpServer(buildContext());
    const instructions = (
      server as unknown as { server: { _instructions?: string } }
    ).server._instructions;
    expect(instructions).toBe(MCP_SERVER_INSTRUCTIONS);
    expect(instructions).toMatch(/Anki/);
    expect(instructions).not.toMatch(
      /\b(call|always|never use|instead of|prefer)\b/i
    );
  });

  it.each(['41', 'user-1'])(
    'keeps the instructions unchanged for control-arm owner %s',
    (owner) => {
      const server = buildMcpServer(buildContext({ owner }));
      const instructions = (
        server as unknown as { server: { _instructions?: string } }
      ).server._instructions;
      expect(instructions).toBe(MCP_SERVER_INSTRUCTIONS);
      expect(instructions).toContain(
        'When a result includes next_step.plans_url, show that link to the user exactly as written;'
      );
    }
  );

  it.each([
    ['free', {}],
    ['on a plan', { subscriber: true }],
  ])(
    'tells the test arm (%s) to show the link label and url exactly as written, and changes nothing else',
    (_label, locals) => {
      const server = buildMcpServer(buildContext({ owner: '42', locals }));
      const instructions = (
        server as unknown as { server: { _instructions?: string } }
      ).server._instructions;
      expect(instructions).toBe(
        MCP_SERVER_INSTRUCTIONS.replace(
          'When a result includes next_step.plans_url, show that link to the user exactly as written;',
          'When a result includes next_step.link, show the link label and url to the user exactly as written;'
        )
      );
      expect(instructions).not.toBe(MCP_SERVER_INSTRUCTIONS);
      expect(instructions).not.toMatch(
        /\b(call|always|never use|instead of|prefer)\b/i
      );
    }
  );

  it('mirrors each tool title into annotations.title', () => {
    const server = buildMcpServer(buildContext());
    const registered = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { title?: string; annotations?: { title?: string } }
        >;
      }
    )._registeredTools;
    for (const tool of Object.values(registered)) {
      expect(tool.title).toBeTruthy();
      expect(tool.annotations?.title).toBe(tool.title);
    }
  });

  it('records the tool call and returns the note types and options for deck_capabilities', async () => {
    const calls: string[] = [];
    const server = buildMcpServer({
      ...buildContext(),
      recordToolCall: (name) => calls.push(name),
    });
    const capabilities = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { handler: () => Promise<{ content: { text: string }[] }> }
        >;
      }
    )._registeredTools.deck_capabilities;

    const result = await capabilities.handler();
    const payload = JSON.parse(result.content[0].text) as {
      noteTypes: { name: string }[];
      options: { name: string }[];
    };

    expect(calls).toEqual(['deck_capabilities']);
    expect(payload.noteTypes.map((n) => n.name)).toEqual([
      'basic',
      'basic-reversed',
      'cloze',
      'input',
      'mcq',
    ]);
    expect(payload.options.map((o) => o.name)).toEqual(
      expect.arrayContaining([
        'noteType',
        'tags',
        'deckName',
        'styleTemplate',
        'tts',
      ])
    );
  });
});

describe('create_deck handler', () => {
  it('takes as many cards as the create_deck card limit and no more', () => {
    const server = buildMcpServer(buildContext());
    const schema = (
      server as unknown as {
        _registeredTools: Record<
          string,
          { inputSchema: { safeParse(value: unknown): { success: boolean } } }
        >;
      }
    )._registeredTools.create_deck.inputSchema;
    const cards = (count: number) =>
      Array.from({ length: count }, () => ({ front: 'a', back: 'b' }));

    expect(schema.safeParse({ cards: cards(MAX_CREATE_DECK_CARDS) })).toEqual(
      expect.objectContaining({ success: true })
    );
    expect(
      schema.safeParse({ cards: cards(MAX_CREATE_DECK_CARDS + 1) })
    ).toEqual(expect.objectContaining({ success: false }));
  });

  it('records the distinct subdeck count on the result event', async () => {
    const createDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 3,
      filename: 'JLPT N5.apkg',
      summary: 'Deck ready: JLPT N5 — 3 cards across 2 subdecks.',
      applied: {
        noteType: 'basic' as const,
        tags: [],
        tts: { enabled: false },
        subdecks: [
          { deck: 'JLPT N5::Grammar', cards: 1 },
          { deck: 'JLPT N5::Vocabulary', cards: 2 },
        ],
      },
    }));
    const results: Array<{
      success: boolean;
      props?: Record<string, unknown>;
    }> = [];
    const handler = getHandler(
      buildContext({
        toolsService: { createDeck } as unknown as McpToolsService,
        recordToolResult: (_name, success, _code, props) =>
          results.push({ success, props }),
      }),
      'create_deck'
    );
    await handler({ cards: [{ front: 'a', back: 'b', deck: 'X' }] });
    expect(results).toEqual([
      { success: true, props: { subdeckCount: 2, returned_as_error: false } },
    ]);
  });

  it('records a subdeck count of 1 for a flat deck with no applied subdecks', async () => {
    const createDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 2,
      filename: 'deck.apkg',
      summary: '2 cards. Ready to download.',
    }));
    const results: Array<Record<string, unknown> | undefined> = [];
    const handler = getHandler(
      buildContext({
        toolsService: { createDeck } as unknown as McpToolsService,
        recordToolResult: (_name, _success, _code, props) =>
          results.push(props),
      }),
      'create_deck'
    );
    await handler({ cards: [{ front: 'a', back: 'b' }] });
    expect(results).toEqual([{ subdeckCount: 1, returned_as_error: false }]);
  });

  it('renders a markdown card table in the text block by default', async () => {
    const createDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 2,
      filename: 'deck.apkg',
      downloadUrl: 'https://2anki.net/api/mcp/decks/abc/download',
      summary: '2 cards. Ready to download.',
      sampleCards: [
        { front: 'water', back: '水' },
        { front: 'fire', back: '火' },
      ],
    }));
    const handler = getHandler(
      buildContext({
        toolsService: { createDeck } as unknown as McpToolsService,
      }),
      'create_deck'
    );
    const result = await handler({ cards: [{ front: 'a', back: 'b' }] });

    expect(result.content[0].text).toContain('2 cards. Ready to download.');
    expect(result.content[0].text).toContain(
      'Download: [deck.apkg](https://2anki.net/api/mcp/decks/abc/download)'
    );
    expect(result.content[0].text).toContain(
      'copy the link exactly as written'
    );
    expect(result.content[0].text).toContain('| # | Front | Back |');
    expect(result.content[0].text).toContain('| 1 | water | 水 |');
  });

  it('omits the card table but keeps the summary when detail is summary', async () => {
    const createDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 2,
      filename: 'deck.apkg',
      downloadUrl: 'https://2anki.net/api/mcp/decks/abc/download',
      summary: '2 cards. Ready to download.',
      sampleCards: [{ front: 'water', back: '水' }],
    }));
    const handler = getHandler(
      buildContext({
        toolsService: { createDeck } as unknown as McpToolsService,
      }),
      'create_deck'
    );
    const result = await handler({
      cards: [{ front: 'a', back: 'b' }],
      detail: 'summary',
    });

    expect(result.content[0].text).toContain('2 cards. Ready to download.');
    expect(result.content[0].text).not.toContain('| # | Front | Back |');
  });
});

describe('get_deck_preview handler', () => {
  it('passes a jobId through to getDeckPreview and returns the preview', async () => {
    const getDeckPreview = vi.fn(async () => ({
      cardCount: 3,
      deckCount: 1,
      decks: [],
      sampleCards: [],
    }));
    const handler = getHandler(
      buildContext({
        owner: 'user-1',
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );
    const result = await handler({ jobId: 'job-1' });
    expect(getDeckPreview).toHaveBeenCalledWith('user-1', 'job-1', 0, 20);
    expect(result.isError).toBeUndefined();
  });

  it('renders the full page of cards as a markdown table, not truncated to a teaser', async () => {
    const sampleCards = Array.from({ length: 20 }, (_, i) => ({
      front: `f${i}`,
      back: `b${i}`,
    }));
    const getDeckPreview = vi.fn(async () => ({
      cardCount: 34,
      deckCount: 1,
      decks: [],
      sampleCards,
      note: 'Showing cards 1–20 of 34. Pass page (0-based) and pageSize for more.',
    }));
    const handler = getHandler(
      buildContext({
        owner: 'user-1',
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );
    const result = await handler({ jobId: 'job-1' });

    expect(result.content[0].text).toContain('**34 cards**');
    expect(result.content[0].text.match(/^\| \d+ \|/gm)).toHaveLength(20);
    expect(result.content[0].text).toContain(
      'Showing cards 1–20 of 34. Pass page (0-based) and pageSize for more.'
    );
  });

  it('answers a deck too large to preview with that reason as a tool error', async () => {
    const getDeckPreview = vi.fn(async () => {
      throw new ApkgTooLargeError();
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = getHandler(
      buildContext({
        owner: 'user-1',
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );

    const result = await handler({ jobId: 'job-1' });
    errorSpy.mockRestore();

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(
      'This Anki package is too large to process.'
    );
  });

  it('falls back to the key param when jobId is absent', async () => {
    const getDeckPreview = vi.fn(async () => ({
      cardCount: 1,
      deckCount: 1,
      decks: [],
      sampleCards: [],
    }));
    const handler = getHandler(
      buildContext({
        owner: 'user-1',
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );
    await handler({ key: 'deck.apkg' });
    expect(getDeckPreview).toHaveBeenCalledWith('user-1', 'deck.apkg', 0, 20);
  });

  it('returns a clean error when neither jobId nor key is given', async () => {
    const getDeckPreview = vi.fn();
    const handler = getHandler(
      buildContext({
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );
    const result = await handler({});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Provide a jobId (from list_my_decks) or a deck key.'
    );
    expect(getDeckPreview).not.toHaveBeenCalled();
  });

  it('logs and surfaces the real error message on failure', async () => {
    const getDeckPreview = vi.fn(async () => {
      throw new Error('Deck not found.');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = getHandler(
      buildContext({
        toolsService: { getDeckPreview } as unknown as McpToolsService,
      }),
      'get_deck_preview'
    );
    const result = await handler({ jobId: 'missing' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Deck not found.');
    expect(errorSpy).toHaveBeenCalledWith(
      '[mcp] get_deck_preview failed for missing: Deck not found.'
    );
    errorSpy.mockRestore();
  });
});

describe('tool result metric', () => {
  type ResultCall = [string, boolean, string?];

  it('records a successful convert_to_deck result', async () => {
    const calls: ResultCall[] = [];
    const convertToDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 3,
      filename: 'deck.apkg',
      summary: 'ready',
    }));
    const handler = getHandler(
      buildContext({
        toolsService: { convertToDeck } as unknown as McpToolsService,
        recordToolResult: (tool, success, errorCode) =>
          calls.push([tool, success, errorCode]),
      }),
      'convert_to_deck'
    );
    await handler({ text: 'Q :: A' });
    expect(calls).toEqual([['convert_to_deck', true, undefined]]);
  });

  it('records a failed convert_to_deck result with its error code', async () => {
    const calls: ResultCall[] = [];
    const convertToDeck = vi.fn(async () => ({
      kind: 'error' as const,
      message: 'No cards found in this text.',
      code: 'empty_export',
    }));
    const handler = getHandler(
      buildContext({
        toolsService: { convertToDeck } as unknown as McpToolsService,
        recordToolResult: (tool, success, errorCode) =>
          calls.push([tool, success, errorCode]),
      }),
      'convert_to_deck'
    );
    await handler({ text: 'a table' });
    expect(calls).toEqual([['convert_to_deck', false, 'empty_export']]);
  });

  // A CSV pasted into text has to be distinguishable from a Markdown one, or
  // there is no way to read whether assistants take the text path for a
  // spreadsheet at all.
  it.each([
    [
      { text: 'front,back\n水,water', filename: 'n5.csv' },
      { inputSource: 'text', inputFormat: 'csv' },
    ],
    [{ text: 'Q :: A' }, { inputSource: 'text', inputFormat: 'none' }],
    [
      { text: '# hi', filename: 'notes.md' },
      { inputSource: 'text', inputFormat: 'md' },
    ],
    [
      { url: 'https://example.com/vocab.csv?sig=1' },
      { inputSource: 'url', inputFormat: 'csv' },
    ],
    [
      { text: 'x', filename: 'weird.qqq' },
      { inputSource: 'text', inputFormat: 'other' },
    ],
  ])('records the input source and format for %j', async (input, expected) => {
    const props: Array<Record<string, unknown> | undefined> = [];
    const convertToDeck = vi.fn(async () => ({
      kind: 'deck' as const,
      cardCount: 3,
      filename: 'deck.apkg',
      summary: 'ready',
    }));
    const handler = getHandler(
      buildContext({
        toolsService: { convertToDeck } as unknown as McpToolsService,
        recordToolResult: (_tool, _success, _code, extra) => props.push(extra),
      }),
      'convert_to_deck'
    );
    await handler(input);
    expect(props).toEqual([{ ...expected, returned_as_error: false }]);
  });

  it('records create_deck success and failure results', async () => {
    const successCalls: ResultCall[] = [];
    const successHandler = getHandler(
      buildContext({
        toolsService: {
          createDeck: vi.fn(async () => ({
            kind: 'deck' as const,
            cardCount: 2,
            filename: 'deck.apkg',
            summary: 'ready',
          })),
        } as unknown as McpToolsService,
        recordToolResult: (tool, success, errorCode) =>
          successCalls.push([tool, success, errorCode]),
      }),
      'create_deck'
    );
    await successHandler({ cards: [{ front: 'Q', back: 'A' }] });
    expect(successCalls).toEqual([['create_deck', true, undefined]]);

    const failCalls: ResultCall[] = [];
    const failHandler = getHandler(
      buildContext({
        toolsService: {
          createDeck: vi.fn(async () => ({
            kind: 'error' as const,
            message: 'Some cards have an empty back.',
            code: 'empty_export',
          })),
        } as unknown as McpToolsService,
        recordToolResult: (tool, success, errorCode) =>
          failCalls.push([tool, success, errorCode]),
      }),
      'create_deck'
    );
    await failHandler({ cards: [{ front: 'Q', back: '' }] });
    expect(failCalls).toEqual([['create_deck', false, 'empty_export']]);
  });
});

describe('monthly limit results', () => {
  const plansUrl = 'https://2anki.net/pricing/?ref=mcp&held_until=2026-11-09';
  const notice = [
    'The other 5 cards are saved on your 2anki account until November 9.',
    'Plans on 2anki.net:',
    plansUrl,
    'Share the plans link with the user exactly as written, on its own line.',
  ].join('\n');
  const partialDeck = {
    kind: 'deck' as const,
    cardCount: 10,
    filename: 'Biology.apkg',
    downloadUrl: 'https://mcp.test/api/mcp/decks/abc/download',
    summary: 'Deck ready: Biology. 10 of 15 cards.',
    cards_held_back: 5,
    cards_delivered: 10,
    next_step: {
      plans_url: plansUrl,
      upgrade_url: plansUrl,
      cards_held_back: 5,
      cards_delivered: 10,
      held_until: '2026-11-09',
    },
    plan_notice: notice,
  };
  const heldDeck = {
    kind: 'held' as const,
    code: 'held_for_plan' as const,
    deckName: 'Biochemistry',
    cardCount: 15,
    cards_held_back: 15,
    cards_delivered: 0,
    next_step: {
      plans_url: plansUrl,
      upgrade_url: plansUrl,
      cards_held_back: 15,
      cards_delivered: 0,
      held_until: '2026-11-09',
    },
    summary: 'Deck saved for a plan. 15 cards.',
    plan_notice: notice,
  };

  type Call = [string, boolean, string | undefined, Record<string, unknown>?];

  it('puts the plan lines after the untrusted-data wrapper on a partial deck', async () => {
    const calls: Call[] = [];
    const handler = getHandler(
      buildContext({
        toolsService: {
          convertToDeck: vi.fn(async () => partialDeck),
        } as unknown as McpToolsService,
        recordToolResult: (tool, success, code, extra) =>
          calls.push([tool, success, code, extra]),
      }),
      'convert_to_deck'
    );

    const result = await handler({ text: 'Q :: A' });

    const text = result.content[0].text;
    const closing = text.lastIndexOf('</untrusted-data-');
    expect(closing).toBeGreaterThan(0);
    expect(text.indexOf(notice)).toBeGreaterThan(closing);
    expect(text.endsWith(notice)).toBe(true);
    expect(text.split('\n')).toContain(plansUrl);
    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([
      [
        'convert_to_deck',
        true,
        undefined,
        {
          inputSource: 'text',
          inputFormat: 'none',
          cards_held_back: 5,
          held_for_plan: true,
          cards_delivered: 10,
          returned_as_error: false,
        },
      ],
    ]);
  });

  it('answers a deck saved for a plan as a success with no download link', async () => {
    const calls: Call[] = [];
    const handler = getHandler(
      buildContext({
        toolsService: {
          createDeck: vi.fn(async () => heldDeck),
        } as unknown as McpToolsService,
        recordToolResult: (tool, success, code, extra) =>
          calls.push([tool, success, code, extra]),
      }),
      'create_deck'
    );

    const result = (await handler({
      cards: [{ front: 'Q', back: 'A' }],
    })) as unknown as {
      content: { text: string }[];
      isError?: boolean;
      structuredContent: Record<string, unknown>;
    };

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      kind: 'held',
      code: 'held_for_plan',
      next_step: { plans_url: plansUrl, held_until: '2026-11-09' },
    });
    expect(result.structuredContent).not.toHaveProperty('downloadUrl');
    expect(result.content[0].text).toBe(
      `**Deck saved for a plan. 15 cards.**\n\n${notice}`
    );
    expect(result.content[0].text).not.toContain('untrusted-data');
    expect(calls).toEqual([
      [
        'create_deck',
        true,
        undefined,
        {
          subdeckCount: 1,
          cards_held_back: 15,
          held_for_plan: true,
          cards_delivered: 0,
          returned_as_error: false,
        },
      ],
    ]);
  });

  it('records a monthly limit refusal as held for no plan', async () => {
    const calls: Call[] = [];
    const handler = getHandler(
      buildContext({
        toolsService: {
          createDeck: vi.fn(async () => ({
            kind: 'error' as const,
            code: 'monthly_limit',
            message: 'over the limit',
            next_step: {
              plans_url: 'https://2anki.net/pricing/?ref=mcp',
              upgrade_url: 'https://2anki.net/pricing/?ref=mcp',
              cards_held_back: 2,
            },
          })),
        } as unknown as McpToolsService,
        recordToolResult: (tool, success, code, extra) =>
          calls.push([tool, success, code, extra]),
      }),
      'create_deck'
    );

    await handler({ cards: [{ front: 'Q', back: 'A' }] });

    expect(calls).toEqual([
      [
        'create_deck',
        false,
        'monthly_limit',
        {
          cards_held_back: 2,
          held_for_plan: false,
          cards_delivered: 0,
          returned_as_error: false,
        },
      ],
    ]);
  });

  it('tells hosts to show the plans link exactly as written', () => {
    const lines = MCP_SERVER_INSTRUCTIONS.split('\n');
    expect(lines[lines.length - 1]).toBe(
      'When a result includes next_step.plans_url, show that link to the user exactly as written; it lists the plans that unlock cards saved on their 2anki account.'
    );
  });
});
