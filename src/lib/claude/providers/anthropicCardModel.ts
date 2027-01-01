import type Anthropic from '@anthropic-ai/sdk';
import type {
  CardModelProvider,
  CardModelReply,
  CardModelStop,
  ChunkCardsRequest,
  FileConversionRequest,
  PdfPageRequest,
} from './CardModelProvider';

export const ANTHROPIC_CARD_MODEL = 'claude-sonnet-5';

// Sonnet 5 defaults to high effort, and its adaptive thinking spends from the
// same max_tokens as the cards. On dense notes the thinking took over half of
// CHUNK_MAX_TOKENS and the answer was cut off, which re-bills the chunk as
// halves. At low effort the same chunk finished with about the same cards.
const CHUNK_OUTPUT_CONFIG = { effort: 'low' } as const;

const CACHE_BREAKPOINT = { type: 'ephemeral' } as const;

interface AnthropicAnswer {
  model?: string;
  content: Array<{ type: string; text?: string }>;
  stop_reason: string | null;
  usage?: CardModelReply['usage'];
}

// A chunk request can drop mid-stream (the Anthropic SDK does not auto-retry a
// stream that fails after it started) or hit a transient gateway/overload. These
// are worth one more attempt; auth/validation/4xx errors are not.
export function isTransientAnthropicError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const ctor = error.constructor?.name;
  if (ctor === 'APIConnectionError' || ctor === 'APIConnectionTimeoutError') {
    return true;
  }
  const status = (error as { status?: unknown }).status;
  if (typeof status === 'number') {
    return (
      status === 408 ||
      status === 409 ||
      status === 429 ||
      status === 529 ||
      status >= 500
    );
  }
  return false;
}

function stopOf(stopReason: string | null): CardModelStop {
  if (stopReason === 'max_tokens') return 'max_tokens';
  if (stopReason === 'refusal') return 'refusal';
  return 'end';
}

function replyOf(answer: AnthropicAnswer): CardModelReply {
  return {
    text: answer.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join(''),
    stop: stopOf(answer.stop_reason),
    providerStopReason: answer.stop_reason,
    model: answer.model,
    usage: answer.usage ?? null,
  };
}

export function anthropicChunkContent(
  documentPart: string,
  jobPart: string
): Array<{
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}> {
  const document = {
    type: 'text' as const,
    text: documentPart,
    cache_control: CACHE_BREAKPOINT,
  };
  return jobPart.length > 0
    ? [document, { type: 'text', text: jobPart }]
    : [document];
}

function fileConversionModel(): string {
  return process.env.CLAUDE_FILE_CONVERSION_MODEL ?? ANTHROPIC_CARD_MODEL;
}

export function createAnthropicCardModelProvider(
  client: Anthropic
): CardModelProvider {
  return {
    id: 'anthropic',
    conversionModel: ANTHROPIC_CARD_MODEL,
    isTransientError: isTransientAnthropicError,

    async writeChunkCards(request: ChunkCardsRequest) {
      const stream = client.messages.stream({
        model: ANTHROPIC_CARD_MODEL,
        max_tokens: request.maxTokens,
        output_config: CHUNK_OUTPUT_CONFIG,
        system: [{ type: 'text', text: request.systemPrompt }],
        messages: [
          {
            role: 'user',
            content: anthropicChunkContent(
              request.documentPart,
              request.jobPart
            ),
          },
        ],
      } as Anthropic.MessageStreamParams);
      stream.on('text', () => request.onText());
      return replyOf((await stream.finalMessage()) as AnthropicAnswer);
    },

    // Streamed because the SDK refuses a non-streaming request at the retry's
    // max_tokens before sending it (#5227).
    async readPdfPage(request: PdfPageRequest) {
      const answer = await client.messages
        .stream({
          model: ANTHROPIC_CARD_MODEL,
          max_tokens: request.maxTokens,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: request.image.mediaType,
                    data: request.image.data,
                  },
                },
                // Breakpoint after the image: the truncation retry re-sends this
                // exact page at a larger max_tokens (which does not invalidate
                // the cache), so the image tokens come back as a 0.1x cache read
                // instead of being re-billed in full (#4188).
                {
                  type: 'text',
                  text: request.prompt,
                  cache_control: CACHE_BREAKPOINT,
                },
              ],
            },
          ],
        })
        .finalMessage();
      return replyOf(answer as AnthropicAnswer);
    },

    // The SDK refuses a non-streaming request whose worst-case duration exceeds
    // ten minutes, and it decides that from max_tokens alone, so a 32768 cap
    // has to stream.
    async convertFile(request: FileConversionRequest) {
      const answer = await client.messages
        .stream({
          model: fileConversionModel(),
          max_tokens: request.maxTokens,
          system: [
            {
              type: 'text',
              text: request.systemPrompt,
              cache_control: CACHE_BREAKPOINT,
            },
          ],
          messages: [{ role: 'user', content: request.parts }],
        })
        .finalMessage();
      return replyOf(answer as AnthropicAnswer);
    },
  };
}
