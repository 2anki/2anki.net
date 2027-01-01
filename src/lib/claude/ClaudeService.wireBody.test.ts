import { vi } from 'vitest';

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../data_layer/createAiCreditReaders', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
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
import { TagCardsUseCase } from '../../usecases/chat/TagCardsUseCase';
import {
  AINoteTypeUseCase,
  type NoteTypeStarterInput,
} from '../../usecases/ai/AINoteTypeUseCase';
import { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { InMemoryChatMessagesRepository } from '../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../data_layer/ConversationsRepository';

const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);

const rawBodies: string[] = [];
let replyText = '';

function messageJson(model: string, text: string) {
  return {
    id: 'msg_wire_body_test',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  };
}

function streamedMessage(model: string, text: string): string {
  const events: Array<[string, unknown]> = [
    [
      'message_start',
      {
        type: 'message_start',
        message: { ...messageJson(model, ''), content: [], stop_reason: null },
      },
    ],
    [
      'content_block_start',
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
    ],
    [
      'content_block_delta',
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join('');
}

async function fakeAnthropicEdge(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const raw = String(init?.body);
  rawBodies.push(raw);
  const body = JSON.parse(raw) as Record<string, unknown>;
  const model = String(body.model);
  if (body.stream === true) {
    return new Response(streamedMessage(model, replyText), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  return new Response(JSON.stringify(messageJson(model, replyText)), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const sampleStarter: NoteTypeStarterInput = {
  id: 'basic-clean',
  name: 'Clean Basic',
  description: 'A minimal note type',
  baseType: 'basic',
  noteType: {
    name: 'Clean Basic',
    type: 0 as const,
    tmpls: [{ name: 'Card 1', ord: 0, qfmt: '{{Front}}', afmt: '{{Back}}' }],
    flds: [
      { name: 'Front', ord: 0 },
      { name: 'Back', ord: 1 },
    ],
    css: '.card { color: black; }',
  },
  previewData: { Front: 'Q', Back: 'A' },
  tags: [],
};

const NOTE_TYPE_REPLY = `\`\`\`json\n${JSON.stringify({ reply: 'Done.', starter: sampleStarter })}\n\`\`\``;

function chatUseCase() {
  return new ChatUseCase(
    new InMemoryChatMessagesRepository(),
    new InMemoryConversationsRepository(),
    getAnthropicClient()
  );
}

function photoInput() {
  return {
    imageBase64: Buffer.from('fake photo bytes').toString('base64'),
    mediaType: 'image/png' as const,
    deckName: 'Photo',
    owner: '45',
    isPaying: true,
    imageDimensions: { width: 200, height: 200 },
  };
}

interface Surface {
  name: string;
  reply: string;
  run: () => Promise<unknown>;
  requests: number;
}

const surfaces: Surface[] = [
  {
    name: 'chat with history',
    reply: 'Here is an answer.',
    run: () =>
      chatUseCase().execute({
        user: { owner: 1 },
        content: 'Make cards about photosynthesis',
        conversationHistory: [
          { role: 'user', content: 'What is a leaf?' },
          { role: 'assistant', content: 'A leaf makes sugar.' },
        ],
      }),
    requests: 1,
  },
  {
    name: 'chat with attachments',
    reply: 'Here is an answer.',
    run: () =>
      chatUseCase().execute({
        user: { owner: 1 },
        content: 'Cards from these files',
        conversationHistory: [],
        attachments: [
          {
            mimeType: 'image/png',
            data: Buffer.from('fake png'),
            fileName: 'leaf.png',
          },
          {
            mimeType: 'application/pdf',
            data: Buffer.from('fake pdf'),
            fileName: 'leaf.pdf',
          },
          {
            mimeType: 'text/plain',
            data: Buffer.from('Leaves make sugar from light.'),
            fileName: 'leaf.txt',
          },
        ],
      }),
    requests: 1,
  },
  {
    name: 'chat multiple choice',
    reply: 'No tool call.',
    run: () =>
      chatUseCase().execute({
        user: { owner: 1 },
        content: 'Quiz me on leaves',
        conversationHistory: [],
        templateSlug: 'mcq',
      }),
    requests: 1,
  },
  {
    name: 'chat tagging',
    reply: '[["biology"]]',
    run: () =>
      new TagCardsUseCase(getAnthropicClient()).execute({
        cards: [{ front: 'What does a leaf make?', back: 'Sugar' }],
        userId: 43,
      }),
    requests: 1,
  },
  {
    name: 'note type generate',
    reply: NOTE_TYPE_REPLY,
    run: () => new AINoteTypeUseCase().generate('a clean basic card', 44),
    requests: 1,
  },
  {
    name: 'note type modify',
    reply: NOTE_TYPE_REPLY,
    run: () =>
      new AINoteTypeUseCase().modify(
        sampleStarter,
        'make the font larger',
        [
          { role: 'user', content: 'use a serif font' },
          { role: 'assistant', content: 'Done.' },
        ],
        44
      ),
    requests: 1,
  },
  {
    name: 'photo to deck',
    reply: COMPACT_DECK_REPLY,
    run: () => new PhotoToFlashcardsUseCase().generateCards(photoInput()),
    requests: 1,
  },
  {
    name: 'photo to deck read',
    reply: '[]',
    run: () =>
      new PhotoToFlashcardsUseCase().executeOrOfferChoices(photoInput()),
    requests: 2,
  },
];

describe('the assistant requests Anthropic receives', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-wire-body';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    rawBodies.length = 0;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(surfaces)(
    '$name sends the bytes it sent before the provider interface',
    async (surface) => {
      replyText = surface.reply;
      await Promise.allSettled([surface.run()]);

      expect(rawBodies).toHaveLength(surface.requests);
      const slug = surface.name.replaceAll(' ', '-');
      await expect(rawBodies.join('\n')).toMatchFileSnapshot(
        `__snapshots__/wireBody/${slug}.txt`
      );
    }
  );
});
