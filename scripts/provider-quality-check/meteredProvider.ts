import type {
  CardModelProvider,
  CardModelReply,
  ChunkCardsRequest,
} from '../../src/lib/claude/providers/CardModelProvider';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  inputOnlyCallUsd,
  worstCaseCallUsd,
  type SpendLedger,
} from './spendLedger';

export interface MeteredUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

export interface MeteredProvider {
  provider: CardModelProvider;
  usage(): MeteredUsage;
}

export function emptyUsage(): MeteredUsage {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    costUsd: 0,
  };
}

const onlyChunkCards = (name: string) => () =>
  Promise.reject(new Error(`The quality check does not call ${name}`));

function requestChars(request: ChunkCardsRequest): number {
  return (
    request.systemPrompt.length +
    request.documentPart.length +
    request.jobPart.length
  );
}

export function meterProvider(
  inner: CardModelProvider,
  ledger: SpendLedger
): MeteredProvider {
  const totals = emptyUsage();

  async function writeChunkCards(
    request: ChunkCardsRequest
  ): Promise<CardModelReply> {
    const chars = requestChars(request);
    const hold = ledger.hold(
      inner.id,
      worstCaseCallUsd(inner.cardModel, chars, request.maxTokens)
    );
    totals.calls += 1;
    let reply: CardModelReply;
    try {
      reply = await inner.writeChunkCards(request);
    } catch (error) {
      const inputUsd = inputOnlyCallUsd(inner.cardModel, chars);
      totals.costUsd += inputUsd;
      hold.settle(inputUsd);
      throw error;
    }
    const costUsd = computeUsageCostUsd(
      reply.model ?? inner.cardModel,
      reply.usage
    );
    totals.inputTokens += reply.usage?.input_tokens ?? 0;
    totals.outputTokens += reply.usage?.output_tokens ?? 0;
    totals.cacheWriteTokens += reply.usage?.cache_creation_input_tokens ?? 0;
    totals.cacheReadTokens += reply.usage?.cache_read_input_tokens ?? 0;
    totals.costUsd += costUsd;
    hold.settle(costUsd);
    return { ...reply, usage: null };
  }

  return {
    provider: {
      id: inner.id,
      cardModel: inner.cardModel,
      isTransientError: (error) => inner.isTransientError(error),
      writeChunkCards,
      readPdfPage: onlyChunkCards('readPdfPage'),
      convertFile: onlyChunkCards('convertFile'),
      chatTurn: onlyChunkCards('chatTurn'),
      suggestTags: onlyChunkCards('suggestTags'),
      designNoteType: onlyChunkCards('designNoteType'),
      readPhoto: onlyChunkCards('readPhoto'),
    },
    usage: () => ({ ...totals }),
  };
}
