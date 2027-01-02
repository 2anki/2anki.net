import type OpenAI from 'openai';

import {
  markClaudeApiError,
  markMayHaveBeenAnswered,
  markRefusedBeforeAnyAnswer,
  wasRefusedBeforeAnyAnswer,
} from '../../errors/claudeApiError';
import { AiProviderStoppedError } from './AiProviderUnavailableError';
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
import { OPENAI_CARD_INSTRUCTIONS } from './openaiCardInstructions';
import {
  isOpenAIOutOfCredit,
  isOutOfCreditResponseCode,
  isTransientOpenAIError,
} from './openaiErrors';
import {
  OPENAI_CARD_MODEL,
  OPENAI_MODELS,
  OPENAI_REASONING_EFFORT,
} from './openaiModels';
import {
  alertProviderOutOfCredit,
  type ProviderOutOfCreditAlert,
} from './providerOutOfCreditAlert';
import type { ClaudeUsage } from '../pricing';

type Responses = OpenAI.Responses.Response;
type InputContent = OpenAI.Responses.ResponseInputContent;
type InputItem = OpenAI.Responses.ResponseInputItem;
type CreateParams = Omit<
  OpenAI.Responses.ResponseCreateParamsNonStreaming,
  'stream'
>;

export const MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;

export interface OpenAICardModelDeps {
  alertOutOfCredit?: ProviderOutOfCreditAlert;
  sleep?: (ms: number) => Promise<void>;
}

class OpenAIResponseFailedError extends Error {
  constructor(readonly code: string | null) {
    super(`OpenAI response failed: ${code ?? 'unknown'}`);
    this.name = 'OpenAIResponseFailedError';
    markClaudeApiError(this);
  }
}

class OpenAIResponseUnfinishedError extends Error {
  constructor(readonly status: string | null) {
    super(`OpenAI response ended unfinished: ${status ?? 'unknown'}`);
    this.name = 'OpenAIResponseUnfinishedError';
    markClaudeApiError(this);
  }
}

const FINISHED_STATUSES = new Set<string | undefined>([
  'completed',
  'incomplete',
]);

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function imageUrl(image: PageImage): string {
  return `data:${image.mediaType};base64,${image.data}`;
}

function inputImage(image: PageImage): InputContent {
  return { type: 'input_image', detail: 'auto', image_url: imageUrl(image) };
}

function inputPart(part: ModelPart): InputContent {
  if (part.type === 'text') return { type: 'input_text', text: part.text };
  if (part.type === 'image') {
    return inputImage({
      data: part.source.data,
      mediaType: part.source.media_type,
    });
  }
  return {
    type: 'input_file',
    filename: 'document.pdf',
    file_data: `data:${part.source.media_type};base64,${part.source.data}`,
  };
}

function textOf(parts: ModelPart[]): string {
  return parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('');
}

function inputTurn(turn: ModelTurn): InputItem {
  if (typeof turn.content === 'string') {
    return { role: turn.role, content: turn.content };
  }
  if (turn.role === 'assistant') {
    return { role: 'assistant', content: textOf(turn.content) };
  }
  return { role: 'user', content: turn.content.map(inputPart) };
}

function functionTool(tool: ModelTool): OpenAI.Responses.FunctionTool {
  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
    strict: false,
  };
}

function usageOf(response: Responses): ClaudeUsage | null {
  const usage = response.usage;
  if (usage == null) return null;
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  const written = usage.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    input_tokens: Math.max(0, usage.input_tokens - cached - written),
    output_tokens: usage.output_tokens,
    cache_creation_input_tokens: written,
    cache_read_input_tokens: cached,
    output_tokens_details: {
      thinking_tokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
    },
  };
}

function messageParts(response: Responses) {
  return response.output.flatMap((item) =>
    item.type === 'message' ? item.content : []
  );
}

function stopOf(refused: boolean, incomplete: string | undefined) {
  if (refused || incomplete === 'content_filter') return 'refusal';
  if (incomplete === 'max_output_tokens') return 'max_tokens';
  return 'end';
}

function replyOf(response: Responses): CardModelReply {
  const parts = messageParts(response);
  const refused = parts.some((part) => part.type === 'refusal');
  const incomplete = response.incomplete_details?.reason;
  const stop: CardModelStop = stopOf(refused, incomplete);
  return {
    text: parts
      .flatMap((part) => (part.type === 'output_text' ? [part.text] : []))
      .join(''),
    stop,
    providerStopReason: refused
      ? 'refusal'
      : (incomplete ?? response.status ?? null),
    model: response.model,
    usage: usageOf(response),
  };
}

function parsedArguments(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function toolCallsOf(response: Responses): ModelToolCall[] {
  return response.output.flatMap((item) =>
    item.type === 'function_call'
      ? [{ name: item.name, input: parsedArguments(item.arguments) }]
      : []
  );
}

function userInput(content: InputContent[]): InputItem[] {
  return [{ role: 'user', content }];
}

export function createOpenAICardModelProvider(
  client: OpenAI,
  deps: OpenAICardModelDeps = {}
): CardModelProvider {
  const alertOutOfCredit = deps.alertOutOfCredit ?? alertProviderOutOfCredit;
  const sleep = deps.sleep ?? defaultSleep;

  async function outOfCredit(code: unknown): Promise<AiProviderStoppedError> {
    console.warn('[ai-provider] out of credit', {
      provider: 'openai',
      code: typeof code === 'string' ? code : 'unknown',
    });
    await alertOutOfCredit('openai');
    return new AiProviderStoppedError();
  }

  async function checked(response: Responses): Promise<Responses> {
    if (FINISHED_STATUSES.has(response.status)) return response;
    if (response.status !== 'failed') {
      throw new OpenAIResponseUnfinishedError(response.status ?? null);
    }
    const code = response.error?.code ?? null;
    if (isOutOfCreditResponseCode(code)) throw await outOfCredit(code);
    throw new OpenAIResponseFailedError(code);
  }

  async function withRetry(
    send: () => Promise<Responses>,
    sentText: () => boolean
  ): Promise<Responses> {
    let earlierAttemptMayHaveBeenAnswered = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await checked(await send());
      } catch (error) {
        const refusedBeforeAnyAnswer: boolean =
          !earlierAttemptMayHaveBeenAnswered &&
          wasRefusedBeforeAnyAnswer(error);
        if (isOpenAIOutOfCredit(error)) {
          const refusal = await outOfCredit(error.code);
          if (refusedBeforeAnyAnswer) markRefusedBeforeAnyAnswer(refusal);
          throw refusal;
        }
        const retry =
          attempt < MAX_ATTEMPTS &&
          !sentText() &&
          isTransientOpenAIError(error);
        if (!retry) {
          if (earlierAttemptMayHaveBeenAnswered && error instanceof Error) {
            markMayHaveBeenAnswered(error);
          }
          throw error;
        }
        earlierAttemptMayHaveBeenAnswered = !refusedBeforeAnyAnswer;
        await sleep(RETRY_BASE_DELAY_MS * attempt);
      }
    }
  }

  function create(params: CreateParams): Promise<Responses> {
    return withRetry(
      () => client.responses.create({ ...params, store: false }),
      () => false
    );
  }

  function streamed(
    params: CreateParams,
    onText?: (text: string) => void
  ): Promise<Responses> {
    let sent = false;
    return withRetry(
      async () => {
        const stream = client.responses.stream({ ...params, store: false });
        stream.on('response.output_text.delta', (event) => {
          sent = true;
          onText?.(event.delta);
        });
        return stream.finalResponse();
      },
      () => sent
    );
  }

  const reasoning = { effort: OPENAI_REASONING_EFFORT } as const;

  return {
    id: 'openai',
    cardModel: OPENAI_CARD_MODEL,
    cardInstructions: OPENAI_CARD_INSTRUCTIONS,
    isTransientError: isTransientOpenAIError,

    async writeChunkCards(request) {
      const content: InputContent[] = [
        { type: 'input_text', text: request.documentPart },
      ];
      if (request.jobPart.length > 0) {
        content.push({ type: 'input_text', text: request.jobPart });
      }
      const response = await streamed(
        {
          model: OPENAI_MODELS.cards,
          instructions: `${request.systemPrompt}\n\n${OPENAI_CARD_INSTRUCTIONS}`,
          input: userInput(content),
          max_output_tokens: request.maxTokens,
          reasoning,
        },
        () => request.onText()
      );
      return replyOf(response);
    },

    async readPdfPage(request) {
      const response = await streamed({
        model: OPENAI_MODELS.pdfPages,
        input: userInput([
          inputImage(request.image),
          { type: 'input_text', text: request.prompt },
        ]),
        max_output_tokens: request.maxTokens,
        reasoning,
      });
      return replyOf(response);
    },

    async convertFile(request) {
      const response = await streamed({
        model: OPENAI_MODELS.fileConversion,
        instructions: request.systemPrompt,
        input: userInput(request.parts.map(inputPart)),
        max_output_tokens: request.maxTokens,
        reasoning,
      });
      return replyOf(response);
    },

    async chatTurn(request): Promise<ChatTurnReply> {
      const tools = request.requiredTools;
      const response = await streamed(
        {
          model: OPENAI_MODELS.chat,
          instructions: request.systemPrompt,
          input: request.turns.map(inputTurn),
          max_output_tokens: request.maxTokens,
          reasoning,
          ...(tools == null
            ? {}
            : { tools: tools.map(functionTool), tool_choice: 'required' }),
        },
        request.onText
      );
      return { ...replyOf(response), toolCalls: toolCallsOf(response) };
    },

    async suggestTags(request) {
      const response = await create({
        model: OPENAI_MODELS.tagging,
        instructions: request.systemPrompt,
        input: request.prompt,
        max_output_tokens: request.maxTokens,
        reasoning,
      });
      return replyOf(response);
    },

    async designNoteType(request) {
      const response = await create({
        model: OPENAI_MODELS.noteType,
        instructions: request.systemPrompt,
        input: request.turns.map(inputTurn),
        max_output_tokens: request.maxTokens,
        reasoning,
      });
      return replyOf(response);
    },

    async readPhoto(request) {
      const response = await create({
        model: OPENAI_MODELS.photo,
        input: userInput([
          inputImage(request.image),
          { type: 'input_text', text: request.prompt },
        ]),
        max_output_tokens: request.maxTokens,
        reasoning,
      });
      return replyOf(response);
    },
  };
}
