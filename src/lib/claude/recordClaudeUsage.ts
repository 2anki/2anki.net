import { track } from '../../services/events/track';
import { ClaudeUsage, computeUsageCostUsd } from './pricing';
import { currentGiftId, noteGiftCharge } from './aiCredits/gift/giftFunding';
import { paidWithBoughtCredits } from './aiCredits/creditPaidUpload/boughtCreditsFunding';
import type { CardModelProviderId } from './providers/CardModelProvider';

export type { ClaudeUsage } from './pricing';

export interface RecordClaudeUsageOptions {
  surface: string;
  model: string | undefined | null;
  usage: ClaudeUsage | undefined | null;
  userId?: number | null;
  anonymousPassId?: number | null;
  requestId?: string;
  documentId?: string;
  durationMs?: number;
  // False for a call Claude declined without writing anything usable: its cost
  // is still recorded for ops, but never counted against anyone's AI credits.
  billable?: boolean;
  provider?: CardModelProviderId;
}

export function recordClaudeUsage(options: RecordClaudeUsageOptions): void {
  const {
    surface,
    model,
    usage,
    userId,
    anonymousPassId,
    requestId,
    documentId,
    durationMs,
    billable: billableByCaller = true,
    provider,
  } = options;
  if (usage == null) return;
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const cacheCreate = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const thinkingTokens = usage.output_tokens_details?.thinking_tokens;
  const thinking = thinkingTokens == null ? '' : ` thinking=${thinkingTokens}`;
  const costUsd = computeUsageCostUsd(model, usage);
  const giftId = currentGiftId();
  if (giftId != null) noteGiftCharge();
  const boughtCredits = paidWithBoughtCredits();
  // Bought credits are charged for a call the model refused, as the gift is:
  // the call cost real input tokens, and an uncharged refusal could be
  // repeated without the balance ever falling.
  const billable = billableByCaller || boughtCredits;
  const request = requestId ? ` request=${requestId}` : '';
  const biller =
    userId ?? (anonymousPassId != null ? `pass:${anonymousPassId}` : 'anon');
  console.info(
    `[claude-usage] surface=${surface} model=${model ?? 'unknown'} user=${biller}${request} input=${input} output=${output}${thinking} cache_create=${cacheCreate} cache_read=${cacheRead} cost_usd=${costUsd}${billable ? '' : ' billable=false'}${giftId == null ? '' : ` gift=${giftId}`}${boughtCredits ? ' paid_with=bought_credits' : ''}`
  );
  try {
    track('ai_usage_recorded', {
      userId: userId ?? null,
      anonymousPassId: anonymousPassId ?? null,
      props: {
        surface,
        model: model ?? 'unknown',
        cost_usd: costUsd,
        ...(provider == null ? {} : { provider }),
        ...(requestId != null ? { request_id: requestId } : {}),
        ...(documentId != null ? { document_id: documentId } : {}),
        ...(durationMs != null ? { duration_ms: durationMs } : {}),
        ...(billable ? {} : { billable: false }),
        ...(giftId == null ? {} : { gift_id: giftId }),
        ...(boughtCredits ? { paid_with: 'bought_credits' } : {}),
        usage: {
          input_tokens: input,
          output_tokens: output,
          cache_creation_input_tokens: cacheCreate,
          cache_read_input_tokens: cacheRead,
        },
      },
    });
  } catch (error) {
    console.error('[claude-usage] failed to record usage event', error);
  }
}
