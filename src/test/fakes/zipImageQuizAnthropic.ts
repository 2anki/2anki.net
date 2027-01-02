import { strToU8, zipSync } from 'fflate';

const PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const IMAGE_QUIZ_HTML =
  '```html\n<ul class="toggle"><li><details><summary>1) Which organelle holds DNA?</summary><p>The nucleus</p></details></li></ul>\n```';

export const CLAUDE_CARDS_JSON = JSON.stringify([
  {
    deck: 'Cell biology',
    cards: [
      { q: 'What holds DNA?', a: 'The nucleus' },
      { q: 'What makes ATP?', a: 'The mitochondrion' },
    ],
  },
]);

export const anthropicEdge = {
  calls: [] as Array<Record<string, unknown>>,
};

export function resetAnthropicEdge(): void {
  anthropicEdge.calls = [];
}

export function photoCalls(): Array<Record<string, unknown>> {
  return anthropicEdge.calls.filter((call) =>
    JSON.stringify(call).includes('"type":"image"')
  );
}

function message(text: string, stopReason: string | null) {
  return {
    id: 'msg_zip_image_quiz_edge',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: text === '' ? [] : [{ type: 'text', text }],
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

function streamedReply(text: string): Response {
  const events: Array<[string, unknown]> = [
    ['message_start', { type: 'message_start', message: message('', null) }],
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
  const body = events
    .map(
      ([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    )
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

export async function fakeAnthropicFetch(
  _input: string | URL | Request,
  init?: RequestInit
): Promise<Response> {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  anthropicEdge.calls.push(body);
  const text = JSON.stringify(body).includes('"type":"image"')
    ? IMAGE_QUIZ_HTML
    : CLAUDE_CARDS_JSON;
  if (body.stream === true) return streamedReply(text);
  return new Response(JSON.stringify(message(text, 'end_turn')), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

export function zipOfQuizPhotos(): Buffer {
  return Buffer.from(
    zipSync(
      { 'quiz-1.png': PNG_HEADER, 'quiz-2.png': PNG_HEADER },
      { level: 0 }
    )
  );
}

export function zipOfQuizPhotosAndNotes(): Buffer {
  return Buffer.from(
    zipSync(
      {
        'quiz-1.png': PNG_HEADER,
        'quiz-2.png': PNG_HEADER,
        'notes.md': strToU8('# Cells\n\nThe nucleus holds DNA.\n'),
      },
      { level: 0 }
    )
  );
}
