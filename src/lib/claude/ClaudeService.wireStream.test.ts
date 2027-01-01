import { vi } from 'vitest';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { getAnthropicClient } from './ClaudeService';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { ChatUseCase } from '../../usecases/chat/ChatUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';

type SseEvent = [string, Record<string, unknown>];

let streamedEvents: SseEvent[] = [];

function messageStart(model: string): SseEvent {
  return [
    'message_start',
    {
      type: 'message_start',
      message: {
        id: 'msg_wire_stream_test',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    },
  ];
}

function messageEnd(stopReason: string): SseEvent[] {
  return [
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
}

function textDeltas(pieces: string[]): SseEvent[] {
  return [
    [
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    ],
    ...pieces.map((text): SseEvent => [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
    ]),
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ];
}

function toolUseDeltas(name: string, jsonPieces: string[]): SseEvent[] {
  return [
    [
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'toolu_wire_stream_test',
          name,
          input: {},
        },
      },
    ],
    ...jsonPieces.map((partial_json): SseEvent => [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json },
      },
    ]),
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
  ];
}

async function fakeAnthropicStreamEdge(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  const events = [messageStart(String(body.model)), ...streamedEvents];
  const sse = events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join('');
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function chatUseCase() {
  const messagesRepo = new InMemoryChatMessagesRepository();
  const useCase = new ChatUseCase(
    messagesRepo,
    new InMemoryConversationsRepository(),
    getAnthropicClient()
  );
  return { messagesRepo, useCase };
}

describe('chat over a streamed Anthropic response', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-wire-stream';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicStreamEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes each streamed token to onToken', async () => {
    streamedEvents = [
      ...textDeltas(['Leaves ', 'make ', 'sugar.']),
      ...messageEnd('end_turn'),
    ];
    const tokens: string[] = [];
    const { useCase } = chatUseCase();

    const result = await useCase.execute({
      user: { owner: 1 },
      content: 'What does a leaf make?',
      conversationHistory: [],
      onToken: (text) => tokens.push(text),
    });

    expect(tokens).toEqual(['Leaves ', 'make ', 'sugar.']);
    expect(result.content).toBe('Leaves make sugar.');
  });

  it('saves the cards from a streamed emit_mcq_cards tool call', async () => {
    const input = JSON.stringify({
      cards: [
        {
          front: 'What does a leaf make?',
          options: ['Sugar', 'Salt', 'Iron', 'Oil'],
          correct_index: 0,
          rationale: 'Photosynthesis makes sugar.',
        },
      ],
    });
    streamedEvents = [
      ...toolUseDeltas('emit_mcq_cards', [
        input.slice(0, 20),
        input.slice(20, 60),
        input.slice(60),
      ]),
      ...messageEnd('tool_use'),
    ];
    const { messagesRepo, useCase } = chatUseCase();

    const result = await useCase.execute({
      user: { owner: 1 },
      content: 'Quiz me on leaves',
      conversationHistory: [],
      templateSlug: 'mcq',
    });

    expect(result.cards).toHaveLength(1);
    expect(result.cards![0]).toMatchObject({
      front: 'What does a leaf make?',
      options: ['Sugar', 'Salt', 'Iron', 'Oil'],
      correctIndex: 0,
      rationale: 'Photosynthesis makes sugar.',
    });
    const persisted = await messagesRepo.listForConversation({
      userId: 1,
      conversationId: result.conversationId,
    });
    const assistantTurn = persisted.find((m) => m.role === 'assistant');
    expect(assistantTurn?.content).toContain('What does a leaf make?');
  });
});
