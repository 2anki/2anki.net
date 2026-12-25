import type Anthropic from '@anthropic-ai/sdk';

import { recordClaudeUsage } from '../../../lib/claude/recordClaudeUsage';
import {
  runAsDocumentPart,
  withAiBudget,
} from '../../../lib/claude/aiSpendGuard';
import { ClaudeRefusalError } from '../../../lib/claude/ClaudeService';
import { carryClaudeApiMarker } from '../../../lib/errors/claudeApiError';

const DEFAULT_MODEL = 'claude-sonnet-5';
// A cap, not a charge — output is billed on tokens actually generated, so a
// generous ceiling costs nothing on documents that were never near it. At the
// old 8192 a dense multi-page PDF hit the cap routinely, and the truncation
// went unchecked, so the user received the front of their document as if it
// were the whole thing.
const MAX_TOKENS = 32768;

// The SDK refuses a non-streaming request whose worst-case duration exceeds ten
// minutes, and it decides that from max_tokens alone: 60min * max_tokens /
// 128000 > 10min, so anything above 21 333 throws client-side before a request
// is ever sent. Raising the cap to 32 768 therefore killed every conversion
// through here until these calls became streaming ones. Lowering the cap would
// bring back the silent truncation the cap exists to prevent, so the calls
// stream instead.

export const CONVERSION_TRUNCATED_MESSAGE =
  'This document is too large to convert in one pass. Split it into smaller parts and convert each one.';

// Silent truncation is the worst outcome: the output parses, the deck builds,
// and the user has no signal that the tail of their document is missing. An
// error they can act on beats half a deck they cannot detect.
function assertNotTruncated(stopReason: string | null | undefined): void {
  if (stopReason === 'max_tokens') {
    throw new FileConversionError(CONVERSION_TRUNCATED_MESSAGE);
  }
}

function joinTextBlocks(content: { type: string; text?: string }[]): string {
  return content
    .filter(
      (block): block is { type: 'text'; text: string } => block.type === 'text'
    )
    .map((block) => block.text)
    .join('');
}

export class FileConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileConversionError';
  }
}

interface ConvertOptions {
  userId?: number | null;
  anonymousPassId?: number | null;
  requestId?: string;
}

function getModel(): string {
  return process.env.CLAUDE_FILE_CONVERSION_MODEL ?? DEFAULT_MODEL;
}

export async function convertWithClaude(
  client: Anthropic,
  systemPrompt: string,
  userContent: Anthropic.ContentBlockParam[],
  options: ConvertOptions = {}
): Promise<string> {
  const systemBlock: Anthropic.Beta.BetaTextBlockParam & {
    cache_control: { type: 'ephemeral' };
  } = {
    type: 'text',
    text: systemPrompt,
    cache_control: { type: 'ephemeral' },
  };

  // Reserve credits for the duration of the call so concurrent file
  // conversions (PrepareDeck fans these out at FILE_CONVERSION_CONCURRENCY)
  // coordinate through the in-flight ledger instead of all passing on the same
  // pre-call balance, mirroring the chunk and PDF-page fan-outs.
  return runAsDocumentPart(() =>
    withAiBudget(
      { userId: options.userId, anonymousPassId: options.anonymousPassId },
      async () => {
        try {
          const response = await client.messages
            .stream({
              model: getModel(),
              max_tokens: MAX_TOKENS,
              system: [systemBlock],
              messages: [{ role: 'user', content: userContent }],
            })
            .finalMessage();
          const text = joinTextBlocks(response.content);
          // What Claude wrote before declining still converts, as on the text
          // and page paths; a refusal with nothing written says so and is
          // recorded without being billed.
          const declinedWithNothing =
            response.stop_reason === 'refusal' && text.trim() === '';
          recordClaudeUsage({
            surface: 'file_conversion',
            model: response.model,
            usage: response.usage,
            userId: options.userId,
            anonymousPassId: options.anonymousPassId,
            requestId: options.requestId,
            billable: !declinedWithNothing,
          });
          assertNotTruncated(response.stop_reason);
          if (declinedWithNothing) {
            throw new ClaudeRefusalError();
          }
          return text;
        } catch (error) {
          if (
            error instanceof FileConversionError ||
            error instanceof ClaudeRefusalError
          ) {
            throw error;
          }
          const message =
            error instanceof Error ? error.message : String(error);
          throw carryClaudeApiMarker(error, new FileConversionError(message));
        }
      }
    )
  );
}
