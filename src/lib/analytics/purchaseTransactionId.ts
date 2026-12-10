import { createHash } from 'node:crypto';

/**
 * The transaction id every purchase report to Google carries. A Checkout
 * Session id unlocks an anonymous pass, so Google gets its SHA-256 instead;
 * the browser receives the same value from the receipt endpoint, so browser
 * and server reports of one purchase still de-duplicate.
 */
export function purchaseTransactionId(checkoutSessionId: string): string {
  return createHash('sha256').update(checkoutSessionId).digest('hex');
}
