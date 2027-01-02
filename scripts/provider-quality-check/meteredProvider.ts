import type {
  CardModelProvider,
  CardModelReply,
  ChunkCardsRequest,
} from '../../src/lib/claude/providers/CardModelProvider';
import { computeUsageCostUsd } from '../../src/lib/claude/pricing';
import {
  providerCallHoldUsd,
  worstCaseCallUsd,
  type SpendLedger,
} from './spendLedger';

export interface SendCount {
  sends: number;
}

export interface QualityCheckProvider extends CardModelProvider {
  countSends?: <T>(count: SendCount, work: () => Promise<T>) => Promise<T>;
}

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

function sendCalls<T>(
  inner: QualityCheckProvider,
  count: SendCount,
  work: () => Promise<T>
): Promise<T> {
  return inner.countSends == null ? work() : inner.countSends(count, work);
}

function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let previous: Promise<unknown> = Promise.resolve();
  return (work) => {
    const turn = previous.then(work);
    previous = turn.catch(() => undefined);
    return turn;
  };
}

export function meterProvider(
  inner: QualityCheckProvider,
  ledger: SpendLedger
): MeteredProvider {
  const totals = emptyUsage();
  const inTurn = oneAtATime();

  async function writeOneChunk(
    request: ChunkCardsRequest
  ): Promise<CardModelReply> {
    const refusal = ledger.stoppedBy();
    if (refusal != null) throw refusal;
    const chars = requestChars(request);
    const holdUsd = providerCallHoldUsd(
      inner.id,
      inner.cardModel,
      chars,
      request.maxTokens
    );
    const attemptUsd = worstCaseCallUsd(
      inner.cardModel,
      chars,
      request.maxTokens
    );
    const hold = ledger.hold(inner.id, holdUsd);
    totals.calls += 1;
    const count: SendCount = { sends: 0 };
    let reply: CardModelReply;
    try {
      reply = await sendCalls(inner, count, () =>
        inner.writeChunkCards(request)
      );
    } catch (error) {
      const failedUsd = Math.max(holdUsd, count.sends * attemptUsd);
      totals.costUsd += failedUsd;
      hold.settle(failedUsd);
      throw error;
    }
    const earlierSends = Math.max(0, count.sends - 1);
    const costUsd =
      computeUsageCostUsd(reply.model ?? inner.cardModel, reply.usage) +
      earlierSends * attemptUsd;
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
      writeChunkCards: (request) => inTurn(() => writeOneChunk(request)),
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
