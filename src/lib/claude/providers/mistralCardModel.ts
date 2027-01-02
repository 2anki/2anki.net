import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import type {
  CardModelProvider,
  CardModelReply,
  CardModelStop,
  ChatTurnReply,
  ModelPart,
  ModelTool,
  ModelToolCall,
  ModelTurn,
  PageImage,
} from './CardModelProvider';
import {
  MistralApiError,
  MistralConnectionError,
  MistralResponseFailedError,
  MistralResponseUnfinishedError,
  isMistralOutOfCredit,
  isTransientMistralError,
  mistralApiErrorOf,
} from './mistralErrors';
import {
  MISTRAL_CARD_MODEL,
  MISTRAL_CARD_REASONING_EFFORT,
  MISTRAL_MODELS,
  MISTRAL_TAGGING_REASONING_EFFORT,
} from './mistralModels';
import {
  alertProviderOutOfCredit,
  type ProviderOutOfCreditAlert,
} from './providerOutOfCreditAlert';
import type { ClaudeUsage } from '../pricing';

const MISTRAL_CHAT_COMPLETIONS_URL =
  'https://api.mistral.ai/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 600_000;
export const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;

type Fetch = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface MistralCardModelDeps {
  alertOutOfCredit?: ProviderOutOfCreditAlert;
  sleep?: (ms: number) => Promise<void>;
  fetch?: Fetch;
}

type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: string }
  | { type: 'document_url'; document_url: string };

interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

interface FunctionTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

interface CompletionRequest {
  model: string;
  messages: Message[];
  max_tokens: number;
  reasoning_effort: string;
  tools?: FunctionTool[];
  tool_choice?: 'any';
}

interface ReplyChunk {
  type?: string;
  text?: unknown;
}

type ReplyContent = string | ReplyChunk[] | null | undefined;

interface MistralUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
}

interface Completion {
  choices?: Array<{
    message?: {
      content?: ReplyContent;
      tool_calls?: Array<{
        function?: { name?: string; arguments?: unknown };
      }> | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: MistralUsage | null;
}

interface StreamChunk {
  choices?: Array<{
    delta?: { content?: ReplyContent };
    finish_reason?: string | null;
  }>;
  usage?: MistralUsage | null;
}

interface Answer {
  text: string;
  finishReason: string;
  model: string;
  usage: MistralUsage | null;
  toolCalls: ModelToolCall[];
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const globalFetch: Fetch = (input, init) => globalThis.fetch(input, init);

function dataUri(mediaType: string, data: string): string {
  return `data:${mediaType};base64,${data}`;
}

function imagePart(image: PageImage): ContentPart {
  return { type: 'image_url', image_url: dataUri(image.mediaType, image.data) };
}

function contentPart(part: ModelPart): ContentPart {
  if (part.type === 'text') return { type: 'text', text: part.text };
  if (part.type === 'image') {
    return imagePart({
      data: part.source.data,
      mediaType: part.source.media_type,
    });
  }
  return {
    type: 'document_url',
    document_url: dataUri(part.source.media_type, part.source.data),
  };
}

function textOfParts(parts: ModelPart[]): string {
  return parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');
}

function message(turn: ModelTurn): Message {
  if (typeof turn.content === 'string') {
    return { role: turn.role, content: turn.content };
  }
  if (turn.role === 'assistant') {
    return { role: 'assistant', content: textOfParts(turn.content) };
  }
  return { role: 'user', content: turn.content.map(contentPart) };
}

function system(prompt: string): Message {
  return { role: 'system', content: prompt };
}

function functionTool(tool: ModelTool): FunctionTool {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  };
}

function answerText(content: ReplyContent): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  return content
    .flatMap((chunk) =>
      chunk.type === 'text' && typeof chunk.text === 'string'
        ? [chunk.text]
        : []
    )
    .join('');
}

function parsedArguments(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function usageOf(usage: MistralUsage | null): ClaudeUsage | null {
  if (usage == null) return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    input_tokens: Math.max(0, (usage.prompt_tokens ?? 0) - cached),
    output_tokens: usage.completion_tokens ?? 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
  };
}

function stopOf(finishReason: string): CardModelStop {
  if (finishReason === 'length' || finishReason === 'model_length') {
    return 'max_tokens';
  }
  return 'end';
}

function replyOf(answer: Answer): CardModelReply {
  return {
    text: answer.text,
    stop: stopOf(answer.finishReason),
    providerStopReason: answer.finishReason,
    model: answer.model,
    usage: usageOf(answer.usage),
  };
}

function finished(answer: Answer): Answer {
  if (answer.finishReason === 'error') {
    throw new MistralResponseFailedError('error');
  }
  return answer;
}

async function completionAnswer(
  response: Response,
  requestedModel: string
): Promise<Answer> {
  let completion: Completion;
  try {
    completion = (await response.json()) as Completion;
  } catch {
    throw new MistralResponseFailedError('unreadable');
  }
  const choice = completion.choices?.[0];
  if (choice?.finish_reason == null) {
    throw new MistralResponseUnfinishedError();
  }
  return finished({
    text: answerText(choice.message?.content),
    finishReason: choice.finish_reason,
    model: requestedModel,
    usage: completion.usage ?? null,
    toolCalls: (choice.message?.tool_calls ?? []).map((call) => ({
      name: call.function?.name ?? '',
      input: parsedArguments(call.function?.arguments),
    })),
  });
}

function streamChunkOf(payload: string): StreamChunk {
  try {
    return JSON.parse(payload) as StreamChunk;
  } catch {
    throw new MistralResponseFailedError('unreadable_stream');
  }
}

async function streamedAnswer(
  response: Response,
  requestedModel: string,
  onText: (text: string) => void
): Promise<Answer> {
  const reader = response.body?.getReader();
  if (reader == null) throw new MistralResponseUnfinishedError();
  const decoder = new TextDecoder();
  const answer: Answer = {
    text: '',
    finishReason: '',
    model: requestedModel,
    usage: null,
    toolCalls: [],
  };

  const apply = (chunk: StreamChunk) => {
    if (chunk.usage != null) answer.usage = chunk.usage;
    const choice = chunk.choices?.[0];
    const text = answerText(choice?.delta?.content);
    if (text.length > 0) {
      answer.text += text;
      onText(text);
    }
    if (choice?.finish_reason != null) {
      answer.finishReason = choice.finish_reason;
    }
  };

  const handle = (event: string) => {
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice('data:'.length).trim();
      if (payload !== '[DONE]') apply(streamChunkOf(payload));
    }
  };

  let buffer = '';
  for (;;) {
    let read: ReadableStreamReadResult<Uint8Array>;
    try {
      read = await reader.read();
    } catch (error) {
      throw new MistralConnectionError(error);
    }
    if (read.done) break;
    buffer += decoder.decode(read.value, { stream: true }).replace(/\r/g, '');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      handle(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
    }
  }
  handle(buffer);
  if (answer.finishReason === '') throw new MistralResponseUnfinishedError();
  return finished(answer);
}

export function createMistralCardModelProvider(
  apiKey: string,
  deps: MistralCardModelDeps = {}
): CardModelProvider {
  const alertOutOfCredit = deps.alertOutOfCredit ?? alertProviderOutOfCredit;
  const sleep = deps.sleep ?? defaultSleep;
  const send = deps.fetch ?? globalFetch;

  async function refuseOutOfCredit(code: string | null): Promise<never> {
    console.warn('[ai-provider] out of credit', {
      provider: 'mistral',
      code: code ?? 'unknown',
    });
    await alertOutOfCredit('mistral');
    throw new AiProviderUnavailableError();
  }

  async function post(body: CompletionRequest & { stream?: true }) {
    let response: Response;
    try {
      response = await send(MISTRAL_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          accept: body.stream ? 'text/event-stream' : 'application/json',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new MistralConnectionError(error);
    }
    if (!response.ok) throw await mistralApiErrorOf(response);
    return response;
  }

  async function withRetry(
    attempt: () => Promise<Answer>,
    sentText: () => boolean
  ): Promise<Answer> {
    for (let tries = 1; ; tries++) {
      try {
        return await attempt();
      } catch (error) {
        if (error instanceof MistralApiError && isMistralOutOfCredit(error)) {
          return refuseOutOfCredit(error.code);
        }
        const retry =
          tries < MAX_ATTEMPTS && !sentText() && isTransientMistralError(error);
        if (!retry) throw error;
        await sleep(RETRY_BASE_DELAY_MS * tries);
      }
    }
  }

  function complete(request: CompletionRequest): Promise<Answer> {
    return withRetry(
      async () => completionAnswer(await post(request), request.model),
      () => false
    );
  }

  function streamed(
    request: CompletionRequest,
    onText?: (text: string) => void
  ): Promise<Answer> {
    let sent = false;
    return withRetry(
      async () =>
        streamedAnswer(
          await post({ ...request, stream: true }),
          request.model,
          (text) => {
            sent = true;
            onText?.(text);
          }
        ),
      () => sent
    );
  }

  const reasoning_effort = MISTRAL_CARD_REASONING_EFFORT;

  return {
    id: 'mistral',
    cardModel: MISTRAL_CARD_MODEL,
    isTransientError: isTransientMistralError,

    async writeChunkCards(request) {
      const content: ContentPart[] = [
        { type: 'text', text: request.documentPart },
      ];
      if (request.jobPart.length > 0) {
        content.push({ type: 'text', text: request.jobPart });
      }
      const answer = await streamed(
        {
          model: MISTRAL_MODELS.cards,
          messages: [system(request.systemPrompt), { role: 'user', content }],
          max_tokens: request.maxTokens,
          reasoning_effort,
        },
        () => request.onText()
      );
      return replyOf(answer);
    },

    async readPdfPage(request) {
      const answer = await streamed({
        model: MISTRAL_MODELS.pdfPages,
        messages: [
          {
            role: 'user',
            content: [
              imagePart(request.image),
              { type: 'text', text: request.prompt },
            ],
          },
        ],
        max_tokens: request.maxTokens,
        reasoning_effort,
      });
      return replyOf(answer);
    },

    async convertFile(request) {
      const answer = await streamed({
        model: MISTRAL_MODELS.fileConversion,
        messages: [
          system(request.systemPrompt),
          { role: 'user', content: request.parts.map(contentPart) },
        ],
        max_tokens: request.maxTokens,
        reasoning_effort,
      });
      return replyOf(answer);
    },

    async chatTurn(request): Promise<ChatTurnReply> {
      const chat: CompletionRequest = {
        model: MISTRAL_MODELS.chat,
        messages: [system(request.systemPrompt), ...request.turns.map(message)],
        max_tokens: request.maxTokens,
        reasoning_effort,
      };
      const tools = request.requiredTools;
      const answer =
        tools == null
          ? await streamed(chat, request.onText)
          : await complete({
              ...chat,
              tools: tools.map(functionTool),
              tool_choice: 'any',
            });
      return { ...replyOf(answer), toolCalls: answer.toolCalls };
    },

    async suggestTags(request) {
      const answer = await complete({
        model: MISTRAL_MODELS.tagging,
        messages: [
          system(request.systemPrompt),
          { role: 'user', content: request.prompt },
        ],
        max_tokens: request.maxTokens,
        reasoning_effort: MISTRAL_TAGGING_REASONING_EFFORT,
      });
      return replyOf(answer);
    },

    async designNoteType(request) {
      const answer = await complete({
        model: MISTRAL_MODELS.noteType,
        messages: [system(request.systemPrompt), ...request.turns.map(message)],
        max_tokens: request.maxTokens,
        reasoning_effort,
      });
      return replyOf(answer);
    },

    async readPhoto(request) {
      const answer = await complete({
        model: MISTRAL_MODELS.photo,
        messages: [
          {
            role: 'user',
            content: [
              imagePart(request.image),
              { type: 'text', text: request.prompt },
            ],
          },
        ],
        max_tokens: request.maxTokens,
        reasoning_effort,
      });
      return replyOf(answer);
    },
  };
}
