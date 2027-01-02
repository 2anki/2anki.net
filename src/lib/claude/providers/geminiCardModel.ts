import type {
  Content,
  FunctionDeclaration,
  GenerateContentConfig,
  GenerateContentResponse,
  GoogleGenAI,
  Part,
} from '@google/genai';
import { FunctionCallingConfigMode } from '@google/genai';

import { markClaudeApiError } from '../../errors/claudeApiError';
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
  asGeminiError,
  isGeminiOutOfCredit,
  isTransientGeminiError,
} from './geminiErrors';
import { escapeRawLatexBackslashes } from './geminiLatexEscapes';
import {
  GEMINI_CARD_MODEL,
  GEMINI_PATHS,
  type GeminiPath,
} from './geminiModels';
import {
  alertProviderOutOfCredit,
  type ProviderOutOfCreditAlert,
} from './providerOutOfCreditAlert';
import type { ClaudeUsage } from '../pricing';

export const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;

export interface GeminiCardModelDeps {
  alertOutOfCredit?: ProviderOutOfCreditAlert;
  sleep?: (ms: number) => Promise<void>;
}

class GeminiResponseUnfinishedError extends Error {
  constructor() {
    super('Gemini response ended without a finish reason');
    this.name = 'GeminiResponseUnfinishedError';
    markClaudeApiError(this);
  }
}

interface GeminiRequest {
  path: GeminiPath;
  systemPrompt?: string;
  contents: Content[];
  maxTokens: number;
  tools?: ModelTool[];
}

interface GeminiAnswer {
  text: string;
  finishReason: string | null;
  blockReason: string | null;
  usage: GenerateContentResponse['usageMetadata'];
  toolCalls: ModelToolCall[];
}

const REFUSAL_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'IMAGE_SAFETY',
]);

const CUT_SHORT_REASONS = new Set(['MAX_TOKENS', 'CONTINUATION']);

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function inlinePart(mimeType: string, data: string): Part {
  return { inlineData: { mimeType, data } };
}

function imagePart(image: PageImage): Part {
  return inlinePart(image.mediaType, image.data);
}

function partOf(part: ModelPart): Part {
  if (part.type === 'text') return { text: part.text };
  return inlinePart(part.source.media_type, part.source.data);
}

function contentOf(turn: ModelTurn): Content {
  const role = turn.role === 'assistant' ? 'model' : 'user';
  if (typeof turn.content === 'string') {
    return { role, parts: [{ text: turn.content }] };
  }
  return { role, parts: turn.content.map(partOf) };
}

function userContent(parts: Part[]): Content[] {
  return [{ role: 'user', parts }];
}

function functionDeclaration(tool: ModelTool): FunctionDeclaration {
  return {
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: tool.inputSchema,
  };
}

function configOf(request: GeminiRequest): GenerateContentConfig {
  const config: GenerateContentConfig = {
    maxOutputTokens: request.maxTokens,
    thinkingConfig: { thinkingLevel: request.path.thinkingLevel },
    store: false,
    automaticContinuation: false,
  };
  if (request.systemPrompt != null) {
    config.systemInstruction = request.systemPrompt;
  }
  const tools = request.tools;
  if (tools != null) {
    config.tools = [{ functionDeclarations: tools.map(functionDeclaration) }];
    config.toolConfig = {
      functionCallingConfig: {
        mode: FunctionCallingConfigMode.ANY,
        allowedFunctionNames: tools.map((tool) => tool.name),
      },
    };
  }
  return config;
}

function answerTextOf(response: GenerateContentResponse): string {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  return parts
    .flatMap((part) =>
      part.thought !== true && part.text != null ? [part.text] : []
    )
    .join('');
}

function toolCallsOf(response: GenerateContentResponse): ModelToolCall[] {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  return parts.flatMap((part) =>
    part.functionCall?.name == null
      ? []
      : [{ name: part.functionCall.name, input: part.functionCall.args ?? {} }]
  );
}

function emptyAnswer(): GeminiAnswer {
  return {
    text: '',
    finishReason: null,
    blockReason: null,
    usage: undefined,
    toolCalls: [],
  };
}

function addResponse(answer: GeminiAnswer, response: GenerateContentResponse) {
  answer.text += answerTextOf(response);
  answer.toolCalls.push(...toolCallsOf(response));
  answer.finishReason =
    response.candidates?.[0]?.finishReason ?? answer.finishReason;
  answer.blockReason =
    response.promptFeedback?.blockReason ?? answer.blockReason;
  answer.usage = response.usageMetadata ?? answer.usage;
}

function finished(answer: GeminiAnswer): GeminiAnswer {
  if (answer.finishReason == null && answer.blockReason == null) {
    throw new GeminiResponseUnfinishedError();
  }
  return answer;
}

function usageOf(answer: GeminiAnswer): ClaudeUsage | null {
  const usage = answer.usage;
  if (usage == null) return null;
  const cached = usage.cachedContentTokenCount ?? 0;
  const thinking = usage.thoughtsTokenCount ?? 0;
  return {
    input_tokens: Math.max(0, (usage.promptTokenCount ?? 0) - cached),
    output_tokens: (usage.candidatesTokenCount ?? 0) + thinking,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens_details: { thinking_tokens: thinking },
  };
}

function stopOf(answer: GeminiAnswer): CardModelStop {
  if (answer.blockReason != null) return 'refusal';
  if (answer.finishReason == null) return 'end';
  if (REFUSAL_REASONS.has(answer.finishReason)) return 'refusal';
  if (CUT_SHORT_REASONS.has(answer.finishReason)) return 'max_tokens';
  return 'end';
}

function replyOf(answer: GeminiAnswer, path: GeminiPath): CardModelReply {
  return {
    text: answer.text,
    stop: stopOf(answer),
    providerStopReason: answer.finishReason ?? answer.blockReason,
    model: path.model,
    usage: usageOf(answer),
  };
}

function withLatexEscaped(reply: CardModelReply): CardModelReply {
  return { ...reply, text: escapeRawLatexBackslashes(reply.text) };
}

async function sdkCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw asGeminiError(error);
  }
}

export function createGeminiCardModelProvider(
  client: GoogleGenAI,
  deps: GeminiCardModelDeps = {}
): CardModelProvider {
  const alertOutOfCredit = deps.alertOutOfCredit ?? alertProviderOutOfCredit;
  const sleep = deps.sleep ?? defaultSleep;

  async function refuseOutOfCredit(code: number): Promise<never> {
    console.warn('[ai-provider] out of credit', { provider: 'gemini', code });
    await alertOutOfCredit('gemini');
    throw new AiProviderUnavailableError();
  }

  async function withRetry(
    send: () => Promise<GeminiAnswer>,
    sentText: () => boolean
  ): Promise<GeminiAnswer> {
    for (let attempt = 1; ; attempt++) {
      try {
        return finished(await send());
      } catch (error) {
        if (isGeminiOutOfCredit(error)) return refuseOutOfCredit(error.status);
        const retry =
          attempt < MAX_ATTEMPTS &&
          !sentText() &&
          isTransientGeminiError(error);
        if (!retry) throw error;
        await sleep(RETRY_BASE_DELAY_MS * attempt);
      }
    }
  }

  function params(request: GeminiRequest) {
    return {
      model: request.path.model,
      contents: request.contents,
      config: configOf(request),
    };
  }

  async function create(request: GeminiRequest): Promise<CardModelReply> {
    const answer = await withRetry(
      async () => {
        const response = await sdkCall(() =>
          client.models.generateContent(params(request))
        );
        const collected = emptyAnswer();
        addResponse(collected, response);
        return collected;
      },
      () => false
    );
    return replyOf(answer, request.path);
  }

  async function streamedAnswer(
    request: GeminiRequest,
    onText?: (text: string) => void
  ): Promise<GeminiAnswer> {
    let sent = false;
    return withRetry(
      async () => {
        const stream = await sdkCall(() =>
          client.models.generateContentStream(params(request))
        );
        const collected = emptyAnswer();
        for (;;) {
          const next = await sdkCall(() => stream.next());
          if (next.done === true) return collected;
          const text = answerTextOf(next.value);
          addResponse(collected, next.value);
          if (text.length > 0) {
            sent = true;
            onText?.(text);
          }
        }
      },
      () => sent
    );
  }

  async function streamed(
    request: GeminiRequest,
    onText?: (text: string) => void
  ): Promise<CardModelReply> {
    return replyOf(await streamedAnswer(request, onText), request.path);
  }

  return {
    id: 'gemini',
    cardModel: GEMINI_CARD_MODEL,
    isTransientError: isTransientGeminiError,

    async writeChunkCards(request) {
      const parts: Part[] = [{ text: request.documentPart }];
      if (request.jobPart.length > 0) parts.push({ text: request.jobPart });
      const reply = await streamed(
        {
          path: GEMINI_PATHS.cards,
          systemPrompt: request.systemPrompt,
          contents: userContent(parts),
          maxTokens: request.maxTokens,
        },
        () => request.onText()
      );
      return withLatexEscaped(reply);
    },

    async readPdfPage(request) {
      const reply = await streamed({
        path: GEMINI_PATHS.pdfPages,
        contents: userContent([
          imagePart(request.image),
          { text: request.prompt },
        ]),
        maxTokens: request.maxTokens,
      });
      return withLatexEscaped(reply);
    },

    convertFile(request) {
      return streamed({
        path: GEMINI_PATHS.fileConversion,
        systemPrompt: request.systemPrompt,
        contents: userContent(request.parts.map(partOf)),
        maxTokens: request.maxTokens,
      });
    },

    async chatTurn(request): Promise<ChatTurnReply> {
      const chatRequest: GeminiRequest = {
        path: GEMINI_PATHS.chat,
        systemPrompt: request.systemPrompt,
        contents: request.turns.map(contentOf),
        maxTokens: request.maxTokens,
        tools: request.requiredTools,
      };
      const answer = await streamedAnswer(chatRequest, request.onText);
      return {
        ...replyOf(answer, chatRequest.path),
        toolCalls: answer.toolCalls,
      };
    },

    suggestTags(request) {
      return create({
        path: GEMINI_PATHS.tagging,
        systemPrompt: request.systemPrompt,
        contents: userContent([{ text: request.prompt }]),
        maxTokens: request.maxTokens,
      });
    },

    designNoteType(request) {
      return create({
        path: GEMINI_PATHS.noteType,
        systemPrompt: request.systemPrompt,
        contents: request.turns.map(contentOf),
        maxTokens: request.maxTokens,
      });
    },

    async readPhoto(request) {
      const reply = await create({
        path: GEMINI_PATHS.photo,
        contents: userContent([
          imagePart(request.image),
          { text: request.prompt },
        ]),
        maxTokens: request.maxTokens,
      });
      return withLatexEscaped(reply);
    },
  };
}
