import { errorName } from '../lib/log/errorName';

export const MAX_PENDING_MAGIC_LINK_DELIVERIES = 100;
// The timeout frees the queue slot; it does not cancel the send still running.
export const MAGIC_LINK_DELIVERY_TIMEOUT_MS = 30_000;

export class MagicLinkDeliveryTimeoutError extends Error {
  constructor() {
    super('Magic link delivery timed out');
    this.name = 'MagicLinkDeliveryTimeoutError';
  }
}

interface DeliveryState {
  pending: number;
  chains: Map<string, Promise<void>>;
}

let state: DeliveryState = { pending: 0, chains: new Map() };

export function resetMagicLinkDeliveriesForTesting(): void {
  state = { pending: 0, chains: new Map() };
}

function withTimeout(deliver: () => Promise<unknown>): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new MagicLinkDeliveryTimeoutError()),
      MAGIC_LINK_DELIVERY_TIMEOUT_MS
    );
    timer.unref?.();
  });
  return Promise.race([Promise.resolve().then(deliver), timedOut]).finally(() =>
    clearTimeout(timer)
  );
}

export function queueMagicLinkDelivery(
  address: string,
  purpose: string,
  deliver: () => Promise<unknown>
): boolean {
  const owner = state;
  if (owner.pending >= MAX_PENDING_MAGIC_LINK_DELIVERIES) {
    console.warn('password_reset.magic_link', {
      outcome: 'queue_full',
      purpose,
    });
    return false;
  }
  owner.pending += 1;
  const previous = owner.chains.get(address) ?? Promise.resolve();
  const current = previous
    .then(() => withTimeout(deliver))
    .then(
      () => undefined,
      (error: unknown) => {
        console.error('password_reset.magic_link', {
          outcome: 'delivery_failed',
          purpose,
          error: errorName(error),
        });
      }
    )
    .finally(() => {
      owner.pending -= 1;
      if (owner.chains.get(address) === current) {
        owner.chains.delete(address);
      }
    });
  owner.chains.set(address, current);
  return true;
}

export async function drainMagicLinkDeliveries(
  timeoutMs: number
): Promise<{ pending: number; stillPending: number }> {
  const owner = state;
  const pending = owner.pending;
  if (pending === 0) {
    return { pending: 0, stillPending: 0 };
  }
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([
    Promise.allSettled([...owner.chains.values()]),
    deadline,
  ]);
  clearTimeout(timer);
  const stillPending = owner.pending;
  const log = stillPending > 0 ? console.warn : console.info;
  log('password_reset.magic_link', {
    outcome: 'shutdown_drain',
    pending,
    still_pending: stillPending,
  });
  return { pending, stillPending };
}
