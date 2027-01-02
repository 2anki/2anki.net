import { recordClaudeUsage } from '../../../lib/claude/recordClaudeUsage';
import type { AiGiftMode } from '../../../lib/claude/aiCredits/gift/giftBalance';
import {
  runAsDocumentPart,
  withAiBudget,
} from '../../../lib/claude/aiSpendGuard';
import { ClaudeRefusalError } from '../../../lib/claude/ClaudeService';
import { carryClaudeApiMarker } from '../../../lib/errors/claudeApiError';
import { AiProviderUnavailableError } from '../../../lib/claude/providers/AiProviderUnavailableError';
import type {
  CardModelProvider,
  CardModelStop,
  FileConversionPart,
} from '../../../lib/claude/providers/CardModelProvider';

// A cap, not a charge — output is billed on tokens actually generated, so a
// generous ceiling costs nothing on documents that were never near it. At the
// old 8192 a dense multi-page PDF hit the cap routinely, and the truncation
// went unchecked, so the user received the front of their document as if it
// were the whole thing.
const MAX_TOKENS = 32768;

export const CONVERSION_TRUNCATED_MESSAGE =
  'This document is too large to convert in one pass. Split it into smaller parts and convert each one.';

// Silent truncation is the worst outcome: the output parses, the deck builds,
// and the user has no signal that the tail of their document is missing. An
// error they can act on beats half a deck they cannot detect.
function assertNotTruncated(stop: CardModelStop): void {
  if (stop === 'max_tokens') {
    throw new FileConversionError(CONVERSION_TRUNCATED_MESSAGE);
  }
}

export class FileConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileConversionError';
  }
}

export interface FileConversionCaller {
  userId: number | null;
  agreedAiProvider?: string;
  anonymousPassId: number | null;
  requestId?: string;
  aiGift?: AiGiftMode | null;
  boughtCredits?: boolean;
}

export const UNATTRIBUTED_FILE_CONVERSION: FileConversionCaller = {
  userId: null,
  anonymousPassId: null,
};

export interface UnchargedFileConversion {
  uncharged: true;
  surface: string;
  userId: number | null;
  anonymousPassId: number | null;
  requestId?: string;
}

export type FileConversionReader =
  | FileConversionCaller
  | UnchargedFileConversion;

export function unchargedFileConversion(
  surface: string,
  owner: {
    userId: number | null;
    anonymousPassId: number | null;
    requestId?: string;
  }
): UnchargedFileConversion {
  return { uncharged: true, surface, ...owner };
}

function isUncharged(
  reader: FileConversionReader
): reader is UnchargedFileConversion {
  return 'uncharged' in reader && reader.uncharged;
}

function budgetSubjectFor(reader: FileConversionReader) {
  if (isUncharged(reader)) {
    return {
      userId: null,
      anonymousPassId: null,
      aiGift: null,
      boughtCredits: false,
    };
  }
  return {
    userId: reader.userId,
    anonymousPassId: reader.anonymousPassId,
    aiGift: reader.aiGift ?? null,
    boughtCredits: reader.boughtCredits === true,
  };
}

export async function convertWithClaude(
  provider: CardModelProvider,
  systemPrompt: string,
  userContent: FileConversionPart[],
  caller: FileConversionReader
): Promise<string> {
  const uncharged = isUncharged(caller);
  // Reserve credits for the duration of the call so concurrent file
  // conversions (PrepareDeck fans these out at FILE_CONVERSION_CONCURRENCY)
  // coordinate through the in-flight ledger instead of all passing on the same
  // pre-call balance, mirroring the chunk and PDF-page fan-outs.
  return runAsDocumentPart(() =>
    withAiBudget(budgetSubjectFor(caller), async () => {
      try {
        const response = await provider.convertFile({
          systemPrompt,
          parts: userContent,
          maxTokens: MAX_TOKENS,
        });
        const text = response.text;
        // What Claude wrote before declining still converts, as on the text
        // and page paths; a refusal with nothing written says so and is
        // recorded without being billed.
        const declinedWithNothing =
          response.stop === 'refusal' && text.trim() === '';
        recordClaudeUsage({
          surface: uncharged ? caller.surface : 'file_conversion',
          model: response.model,
          usage: response.usage,
          userId: caller.userId,
          anonymousPassId: caller.anonymousPassId,
          requestId: caller.requestId,
          billable: !uncharged && !declinedWithNothing,
          provider: provider.id,
        });
        assertNotTruncated(response.stop);
        if (declinedWithNothing) {
          throw new ClaudeRefusalError();
        }
        return text;
      } catch (error) {
        if (
          error instanceof FileConversionError ||
          error instanceof ClaudeRefusalError ||
          error instanceof AiProviderUnavailableError
        ) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw carryClaudeApiMarker(error, new FileConversionError(message));
      }
    })
  );
}
