import type { EventsSink } from '../../services/events/EventsSink';
import type { CheckoutRecoveryOutcome } from '../ops/SendAbandonedCheckoutRecoveryOnExpiryUseCase';
import { errorName } from '../../lib/log/errorName';

type CheckoutExpiredKind = 'pass' | 'subscription' | 'credit_pack' | 'unknown';

const KNOWN_PASS_KINDS: ReadonlySet<string> = new Set(['24h', '7d', '120d']);
const USER_ID_SHAPE = /^[1-9]\d*$/;

function kindOf(
  metadata: Record<string, string> | null,
  mode: string | null
): CheckoutExpiredKind {
  if (metadata?.pass_kind != null) return 'pass';
  if (metadata?.credit_pack === '1') return 'credit_pack';
  if (mode === 'subscription') return 'subscription';
  return 'unknown';
}

function passKindOf(passKind: string): string {
  return KNOWN_PASS_KINDS.has(passKind) ? passKind : 'other';
}

function buyerSignedIn(
  kind: CheckoutExpiredKind,
  metadata: Record<string, string> | null
): boolean {
  if (metadata == null) return false;
  if (kind === 'pass') return metadata.pass_buyer_authenticated === '1';
  return metadata.user_id != null && USER_ID_SHAPE.test(metadata.user_id);
}

export class RecordCheckoutExpiredUseCase {
  constructor(private readonly eventsSink: Pick<EventsSink, 'record'>) {}

  execute(input: {
    metadata: Record<string, string> | null;
    mode: string | null;
    outcome: CheckoutRecoveryOutcome;
  }): void {
    const { metadata, mode, outcome } = input;
    const kind = kindOf(metadata, mode);
    const passKind =
      kind === 'pass' && metadata?.pass_kind != null
        ? passKindOf(metadata.pass_kind)
        : null;
    try {
      this.eventsSink.record({
        name: 'checkout_expired',
        props: {
          kind,
          pass_kind: passKind,
          buyer_signed_in: buyerSignedIn(kind, metadata),
          recovery: outcome.recovery,
          skip_reason:
            outcome.recovery === 'skipped' ? outcome.skipReason : null,
        },
      });
    } catch (error) {
      console.warn('checkout.session.expired.event_failed', {
        error: errorName(error),
      });
    }
  }
}
