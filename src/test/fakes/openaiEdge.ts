import { APIConnectionError } from 'openai';

export type FakeOpenAIStreamCut = 'closed' | 'connection_lost';

export interface FakeOpenAIReply {
  text?: string;
  endsAfterFirstDelta?: FakeOpenAIStreamCut;
  refusal?: string;
  toolCall?: { name: string; arguments: string };
  incomplete?: 'max_output_tokens' | 'content_filter';
  failed?: { code: string; message: string };
  model?: string;
  usage?: {
    input_tokens: number;
    cached_tokens?: number;
    cache_write_tokens?: number;
    output_tokens: number;
    reasoning_tokens?: number;
  };
}

export interface FakeOpenAIError {
  status: number;
  error: { message: string; type: string; code: string | null };
}

export type FakeOpenAIAnswer = FakeOpenAIReply | FakeOpenAIError;

export const OUT_OF_CREDIT_429: FakeOpenAIError = {
  status: 429,
  error: {
    message:
      'You exceeded your current quota, please check your plan and billing details.',
    type: 'insufficient_quota',
    code: 'insufficient_quota',
  },
};

export const RATE_LIMITED_429: FakeOpenAIError = {
  status: 429,
  error: {
    message: 'Rate limit reached for requests.',
    type: 'requests',
    code: 'rate_limit_exceeded',
  },
};

function isError(answer: FakeOpenAIAnswer): answer is FakeOpenAIError {
  return 'status' in answer;
}

function outputOf(reply: FakeOpenAIReply): unknown[] {
  if (reply.toolCall != null) {
    return [
      {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_1',
        status: 'completed',
        name: reply.toolCall.name,
        arguments: reply.toolCall.arguments,
      },
    ];
  }
  const content =
    reply.refusal == null
      ? [{ type: 'output_text', text: reply.text ?? '', annotations: [] }]
      : [{ type: 'refusal', refusal: reply.refusal }];
  return [
    {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      status: 'completed',
      content,
    },
  ];
}

function statusOf(reply: FakeOpenAIReply): string {
  if (reply.failed != null) return 'failed';
  return reply.incomplete == null ? 'completed' : 'incomplete';
}

function responseOf(model: string, reply: FakeOpenAIReply) {
  const usage = reply.usage ?? { input_tokens: 10, output_tokens: 5 };
  return {
    id: 'resp_fake',
    object: 'response',
    created_at: 1,
    model: reply.model ?? model,
    status: statusOf(reply),
    incomplete_details:
      reply.incomplete == null ? null : { reason: reply.incomplete },
    error: reply.failed ?? null,
    instructions: null,
    metadata: {},
    parallel_tool_calls: true,
    temperature: 1,
    top_p: 1,
    tool_choice: 'auto',
    tools: [],
    output: outputOf(reply),
    usage: {
      input_tokens: usage.input_tokens,
      input_tokens_details: {
        cached_tokens: usage.cached_tokens ?? 0,
        cache_write_tokens: usage.cache_write_tokens ?? 0,
      },
      output_tokens: usage.output_tokens,
      output_tokens_details: { reasoning_tokens: usage.reasoning_tokens ?? 0 },
      total_tokens: usage.input_tokens + usage.output_tokens,
    },
  };
}

function serverSentEvents(
  events: Array<{ type: string } & Record<string, unknown>>
): string {
  return events
    .map((event, sequence) => ({ ...event, sequence_number: sequence }))
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
}

function cutStreamEvents(model: string, reply: FakeOpenAIReply): string {
  const started = {
    ...responseOf(model, reply),
    status: 'in_progress',
    output: [],
    usage: null,
  };
  const position = { item_id: 'msg_1', output_index: 0, content_index: 0 };
  return serverSentEvents([
    { type: 'response.created', response: started },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'in_progress',
        content: [],
      },
    },
    {
      type: 'response.content_part.added',
      ...position,
      part: { type: 'output_text', text: '', annotations: [] },
    },
    {
      type: 'response.output_text.delta',
      ...position,
      delta: reply.text ?? '',
      logprobs: [],
    },
  ]);
}

function cutStream(
  model: string,
  reply: FakeOpenAIReply,
  cut: FakeOpenAIStreamCut
): ReadableStream<Uint8Array> {
  const events = new TextEncoder().encode(cutStreamEvents(model, reply));
  let pulls = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(events);
      } else if (cut === 'closed') {
        controller.close();
      } else {
        controller.error(
          new APIConnectionError({ message: 'Connection error.' })
        );
      }
    },
  });
}

function eventStream(model: string, reply: FakeOpenAIReply): string {
  const final = responseOf(model, reply);
  const started = { ...final, status: 'in_progress', output: [], usage: null };
  const events: Array<{ type: string } & Record<string, unknown>> = [
    { type: 'response.created', response: started },
  ];
  if (reply.text != null && reply.toolCall == null && reply.refusal == null) {
    const message = {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      status: 'in_progress',
      content: [],
    };
    const position = { item_id: 'msg_1', output_index: 0, content_index: 0 };
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: message },
      {
        type: 'response.content_part.added',
        ...position,
        part: { type: 'output_text', text: '', annotations: [] },
      },
      {
        type: 'response.output_text.delta',
        ...position,
        delta: reply.text,
        logprobs: [],
      },
      {
        type: 'response.output_text.done',
        ...position,
        text: reply.text,
        logprobs: [],
      },
      {
        type: 'response.content_part.done',
        ...position,
        part: { type: 'output_text', text: reply.text, annotations: [] },
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: final.output[0],
      }
    );
  }
  events.push({
    type:
      reply.incomplete == null ? 'response.completed' : 'response.incomplete',
    response: final,
  });
  return serverSentEvents(events);
}

export interface OpenAIEdge {
  requests: Array<Record<string, unknown>>;
  hosts: string[];
  answers: FakeOpenAIAnswer[];
  fetch: (
    input: string | URL | Request,
    init?: RequestInit
  ) => Promise<Response>;
}

function hostOf(input: string | URL | Request): string {
  return new URL(input instanceof Request ? input.url : String(input)).host;
}

export function createOpenAIEdge(): OpenAIEdge {
  const edge: OpenAIEdge = {
    requests: [],
    hosts: [],
    answers: [],
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      edge.requests.push(body);
      edge.hosts.push(hostOf(input));
      const answer = edge.answers.shift() ?? { text: '' };
      if (isError(answer)) {
        return new Response(JSON.stringify({ error: answer.error }), {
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
      return new Response(JSON.stringify(responseOf(model, answer)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  return edge;
}
