export const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com/';

export type FakeGeminiStreamCut = 'closed' | 'connection_lost';

export interface FakeGeminiReply {
  text?: string;
  thought?: string;
  endsAfterFirstChunk?: FakeGeminiStreamCut;
  finishReason?: string;
  blockReason?: string;
  functionCall?: { name: string; args: Record<string, unknown> };
  modelVersion?: string;
  usage?: {
    promptTokenCount: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount: number;
    thoughtsTokenCount?: number;
  };
}

export interface FakeGeminiError {
  status: number;
  error: { code: number; message: string; status: string };
}

export type FakeGeminiAnswer = FakeGeminiReply | FakeGeminiError;

export const OUT_OF_CREDIT_402: FakeGeminiError = {
  status: 402,
  error: {
    code: 402,
    message:
      'Your prepayment credits are depleted. Please go to AI Studio to manage your billing.',
    status: 'RESOURCE_EXHAUSTED',
  },
};

export const RATE_LIMITED_429: FakeGeminiError = {
  status: 429,
  error: {
    code: 429,
    message: 'Resource has been exhausted (e.g. check quota).',
    status: 'RESOURCE_EXHAUSTED',
  },
};

export interface GeminiRequest {
  model: string;
  streamed: boolean;
  body: Record<string, unknown>;
}

function isError(answer: FakeGeminiAnswer): answer is FakeGeminiError {
  return 'status' in answer;
}

function partsOf(reply: FakeGeminiReply): unknown[] {
  if (reply.functionCall != null) {
    return [{ functionCall: reply.functionCall }];
  }
  const parts: unknown[] = [];
  if (reply.thought != null) parts.push({ text: reply.thought, thought: true });
  parts.push({ text: reply.text ?? '' });
  return parts;
}

function usageOf(reply: FakeGeminiReply) {
  const usage = reply.usage ?? {
    promptTokenCount: 10,
    candidatesTokenCount: 5,
  };
  return {
    ...usage,
    totalTokenCount:
      usage.promptTokenCount +
      usage.candidatesTokenCount +
      (usage.thoughtsTokenCount ?? 0),
  };
}

function responseOf(model: string, reply: FakeGeminiReply) {
  const modelVersion = reply.modelVersion ?? model;
  if (reply.blockReason != null) {
    return {
      promptFeedback: { blockReason: reply.blockReason },
      usageMetadata: usageOf(reply),
      modelVersion,
      responseId: 'resp_fake',
    };
  }
  return {
    candidates: [
      {
        content: { role: 'model', parts: partsOf(reply) },
        finishReason: reply.finishReason ?? 'STOP',
        index: 0,
      },
    ],
    usageMetadata: usageOf(reply),
    modelVersion,
    responseId: 'resp_fake',
  };
}

function serverSentEvents(chunks: unknown[]): string {
  return chunks
    .map((chunk) => `data: ${JSON.stringify(chunk)}\r\n\r\n`)
    .join('');
}

function streamedChunks(model: string, reply: FakeGeminiReply): unknown[] {
  const final = responseOf(model, reply);
  if (reply.blockReason != null || reply.functionCall != null) return [final];
  const text = reply.text ?? '';
  const half = Math.ceil(text.length / 2);
  const opening = {
    candidates: [
      {
        content: { role: 'model', parts: [{ text: text.slice(0, half) }] },
        index: 0,
      },
    ],
    modelVersion: final.modelVersion,
    responseId: 'resp_fake',
  };
  const closing = {
    ...final,
    candidates: [
      {
        content: { role: 'model', parts: [{ text: text.slice(half) }] },
        finishReason: reply.finishReason ?? 'STOP',
        index: 0,
      },
    ],
  };
  return [opening, closing];
}

function cutStream(
  model: string,
  reply: FakeGeminiReply,
  cut: FakeGeminiStreamCut
): ReadableStream<Uint8Array> {
  const opening = {
    candidates: [
      {
        content: { role: 'model', parts: [{ text: reply.text ?? '' }] },
        index: 0,
      },
    ],
    modelVersion: model,
    responseId: 'resp_fake',
  };
  const events = new TextEncoder().encode(serverSentEvents([opening]));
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

const MODEL_IN_URL =
  /\/models\/([^:/]+):(generateContent|streamGenerateContent)/;

export interface GeminiEdge {
  requests: GeminiRequest[];
  answers: FakeGeminiAnswer[];
  fetch: (
    input: string | URL | Request,
    init?: RequestInit
  ) => Promise<Response>;
}

export function createGeminiEdge(): GeminiEdge {
  const edge: GeminiEdge = {
    requests: [],
    answers: [],
    fetch: async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const matched = MODEL_IN_URL.exec(url);
      if (matched == null) throw new Error(`unexpected Gemini URL ${url}`);
      const model = matched[1];
      const streamed = matched[2] === 'streamGenerateContent';
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      edge.requests.push({ model, streamed, body });
      const answer = edge.answers.shift() ?? { text: '' };
      if (isError(answer)) {
        return new Response(JSON.stringify({ error: answer.error }), {
          status: answer.status,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (streamed) {
        const cut = answer.endsAfterFirstChunk;
        const stream =
          cut == null
            ? serverSentEvents(streamedChunks(model, answer))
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
