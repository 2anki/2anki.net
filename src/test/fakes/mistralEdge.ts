export type FakeMistralStreamCut = 'closed' | 'connection_lost';

export interface FakeMistralReply {
  text?: string;
  thinking?: string;
  endsAfterFirstDelta?: FakeMistralStreamCut;
  toolCall?: { name: string; arguments: string };
  finishReason?: 'stop' | 'length' | 'model_length' | 'error' | 'tool_calls';
  model?: string;
  usage?: {
    prompt_tokens: number;
    cached_tokens?: number;
    completion_tokens: number;
  };
}

export interface FakeMistralError {
  status: number;
  body: Record<string, unknown>;
}

export type FakeMistralAnswer = FakeMistralReply | FakeMistralError;

export const MISTRAL_HOST = 'https://api.mistral.ai/';

export const OUT_OF_CREDIT_402: FakeMistralError = {
  status: 402,
  body: {
    object: 'error',
    message: 'Out of credits. Top up your balance to restore access.',
    type: 'billing_wallet_depleted',
    param: null,
    code: '2308',
    raw_status_code: 402,
  },
};

export const RATE_LIMITED_429: FakeMistralError = {
  status: 429,
  body: {
    object: 'error',
    message: 'Rate limit exceeded',
    type: 'rate_limited',
    param: null,
    code: '1300',
    raw_status_code: 429,
  },
};

function isError(answer: FakeMistralAnswer): answer is FakeMistralError {
  return 'status' in answer;
}

function finishOf(reply: FakeMistralReply): string {
  if (reply.finishReason != null) return reply.finishReason;
  return reply.toolCall == null ? 'stop' : 'tool_calls';
}

function usageOf(reply: FakeMistralReply) {
  const usage = reply.usage ?? { prompt_tokens: 10, completion_tokens: 5 };
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.prompt_tokens + usage.completion_tokens,
    prompt_tokens_details: { cached_tokens: usage.cached_tokens ?? 0 },
  };
}

function thinkingChunk(thinking: string) {
  return { type: 'thinking', thinking: [{ type: 'text', text: thinking }] };
}

function messageContent(reply: FakeMistralReply) {
  const text = reply.text ?? '';
  if (reply.thinking == null) return text;
  return [thinkingChunk(reply.thinking), { type: 'text', text }];
}

function completionOf(model: string, reply: FakeMistralReply) {
  const toolCalls =
    reply.toolCall == null
      ? null
      : [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: reply.toolCall.name,
              arguments: reply.toolCall.arguments,
            },
          },
        ];
  return {
    id: 'cmpl_fake',
    object: 'chat.completion',
    created: 1,
    model: reply.model ?? model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.toolCall == null ? messageContent(reply) : '',
          tool_calls: toolCalls,
        },
        finish_reason: finishOf(reply),
      },
    ],
    usage: usageOf(reply),
  };
}

function chunkOf(
  model: string,
  reply: FakeMistralReply,
  delta: Record<string, unknown>,
  finishReason: string | null
) {
  return {
    id: 'cmpl_fake',
    object: 'chat.completion.chunk',
    created: 1,
    model: reply.model ?? model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    usage: finishReason == null ? null : usageOf(reply),
  };
}

function openingChunks(model: string, reply: FakeMistralReply): unknown[] {
  const chunks: unknown[] = [];
  if (reply.thinking != null) {
    chunks.push(
      chunkOf(
        model,
        reply,
        { role: 'assistant', content: [thinkingChunk(reply.thinking)] },
        null
      )
    );
  }
  chunks.push(chunkOf(model, reply, { content: reply.text ?? '' }, null));
  return chunks;
}

function serverSentEvents(chunks: unknown[], done: boolean): string {
  const events = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
  if (done) events.push('data: [DONE]\n\n');
  return events.join('');
}

function eventStream(model: string, reply: FakeMistralReply): string {
  return serverSentEvents(
    [
      ...openingChunks(model, reply),
      chunkOf(model, reply, { content: '' }, finishOf(reply)),
    ],
    true
  );
}

function cutStream(
  model: string,
  reply: FakeMistralReply,
  cut: FakeMistralStreamCut
): ReadableStream<Uint8Array> {
  const events = new TextEncoder().encode(
    serverSentEvents(openingChunks(model, reply), false)
  );
  let pulls = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(events);
      } else if (cut === 'closed') {
        controller.close();
      } else {
        controller.error(new TypeError('terminated'));
      }
    },
  });
}

export interface MistralEdge {
  requests: Array<Record<string, unknown>>;
  urls: string[];
  authorizations: Array<string | null>;
  answers: FakeMistralAnswer[];
  fetch: (
    input: string | URL | Request,
    init?: RequestInit
  ) => Promise<Response>;
}

export function createMistralEdge(): MistralEdge {
  const edge: MistralEdge = {
    requests: [],
    urls: [],
    authorizations: [],
    answers: [],
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      edge.requests.push(body);
      edge.urls.push(String(input instanceof Request ? input.url : input));
      edge.authorizations.push(new Headers(init?.headers).get('authorization'));
      const answer = edge.answers.shift() ?? { text: '' };
      if (isError(answer)) {
        return new Response(JSON.stringify(answer.body), {
          status: answer.status,
          headers: { 'content-type': 'application/json' },
        });
      }
      const model = String(body.model);
      const cut = answer.endsAfterFirstDelta;
      if (body.stream === true) {
        const stream =
          cut == null
            ? eventStream(model, answer)
            : cutStream(model, answer, cut);
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return new Response(JSON.stringify(completionOf(model, answer)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  return edge;
}
