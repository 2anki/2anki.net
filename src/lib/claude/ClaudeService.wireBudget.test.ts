import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

import { generateDeckInfo } from './ClaudeService';
import { resetAiBudgetEdge } from '../../test/fakes/aiBudgetEdge';
import { generateDeckInfoFromPdfImages } from './generateDeckInfoFromPdfImages';
import { convertImageToHTML } from '../../infrastracture/adapters/fileConversion/convertImageToHTML';
import { PhotoToFlashcardsUseCase } from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';

const COMPACT_DECK_REPLY = JSON.stringify([
  { deck: 'Biology', cards: [{ q: 'What does a leaf make?', a: 'Sugar' }] },
]);

const captured: Record<string, unknown>[] = [];
let replyText = '';
const stopReasons: string[] = [];

function messageJson(model: string, text: string, stopReason = 'end_turn') {
  return {
    id: 'msg_wire_budget_test',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
    stop_reason: stopReason,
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
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  captured.push(body);
  const model = String(body.model);
  if (body.stream === true) {
    return new Response(streamedMessage(model, replyText), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  const answer = messageJson(model, replyText, stopReasons.shift());
  return new Response(JSON.stringify(answer), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

let pdfBaseDir: string;

const surfaces = [
  {
    name: 'conversion',
    reply: COMPACT_DECK_REPLY,
    run: () =>
      generateDeckInfo(
        '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>',
        []
      ),
    budget: { model: 'claude-sonnet-5', max_tokens: 32768 },
  },
  {
    name: 'PDF page vision',
    reply: COMPACT_DECK_REPLY,
    run: () =>
      generateDeckInfoFromPdfImages(
        '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
        { mediaBaseDir: pdfBaseDir }
      ),
    budget: { model: 'claude-sonnet-5', max_tokens: 16384 },
  },
  {
    name: 'file conversion',
    reply: '```html\n<ul class="toggle"><li>Q</li></ul>\n```',
    run: () =>
      convertImageToHTML(Buffer.from('fake image bytes').toString('base64'), {
        userId: null,
        anonymousPassId: null,
      }),
    budget: { model: 'claude-sonnet-5', max_tokens: 32768 },
  },
];

describe('the card-writing requests Anthropic bills', () => {
  beforeAll(() => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-wire-budget';
    vi.stubGlobal('fetch', vi.fn(fakeAnthropicEdge));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wire-budget-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-wire'));
    fs.writeFileSync(
      path.join(pdfBaseDir, 'pdf-wire', 'page-1.png'),
      Buffer.from('fake page bytes')
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    vi.stubEnv('CLAUDE_FILE_CONVERSION_MODEL', undefined);
    captured.length = 0;
    stopReasons.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(surfaces)(
    '$name sends the model and max_tokens it sent before the provider interface',
    async (surface) => {
      replyText = surface.reply;
      await surface.run();

      expect(captured.length).toBeGreaterThan(0);
      expect({
        model: captured[0].model,
        max_tokens: captured[0].max_tokens,
      }).toEqual(surface.budget);
    }
  );

  it('photo to deck asks again once at 16384 tokens when the first reply is cut off', async () => {
    replyText = COMPACT_DECK_REPLY;
    stopReasons.push('max_tokens');

    await Promise.allSettled([
      new PhotoToFlashcardsUseCase().generateCards({
        imageBase64: Buffer.from('fake photo bytes').toString('base64'),
        mediaType: 'image/png',
        deckName: 'Photo',
        owner: '45',
        isPaying: true,
        imageDimensions: { width: 200, height: 200 },
      }),
    ]);

    expect(
      captured.map((body) => ({
        model: body.model,
        max_tokens: body.max_tokens,
      }))
    ).toEqual([
      { model: 'claude-sonnet-5', max_tokens: 8192 },
      { model: 'claude-sonnet-5', max_tokens: 16384 },
    ]);
  });
});
