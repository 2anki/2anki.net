import express from 'express';
import { getDefaultEmailService } from '../../../services/EmailService/EmailService';
import UsersService from '../../../services/UsersService';
import UsersRepository from '../../../data_layer/UsersRepository';
import { getDatabase } from '../../../data_layer';
import SubscriptionService from '../../../services/SubscriptionService';
import {
  getStripe,
  updateStoreSubscription,
} from '../../../lib/integrations/stripe';
import type StripeTypes from 'stripe';

function determineLimitKind(
  error: Error | null | undefined
): 'file_size' | 'card_count' {
  if (error?.message?.includes('You can only add 100 cards')) {
    return 'card_count';
  }
  return 'file_size';
}

// Failures here carry user emails and Stripe ids in their messages, and an
// error's name is as writable as its message, so neither is logged. The log
// gets a category picked by type from a fixed list; nothing the error holds
// is read, so a hostile name or getter cannot reach the log or throw.
function failureCategory(err: unknown): string {
  try {
    if (err instanceof TypeError) return 'TypeError';
    if (err instanceof RangeError) return 'RangeError';
    if (err instanceof SyntaxError) return 'SyntaxError';
    if (err instanceof Error) return 'Error';
  } catch {
    // A Proxy whose prototype lookup throws: instanceof itself can throw.
  }
  return 'other';
}

// Where the subscription check stopped. A fixed list, so the log can say which
// call failed without carrying an id, an email or anything the error holds.
type SyncStage =
  | 'setup'
  | 'user_lookup'
  | 'subscription_lookup'
  | 'stripe_client'
  | 'customer_lookup'
  | 'subscription_write';

function logFailure(step: string, err: unknown, stage?: SyncStage) {
  const category = failureCategory(err);
  const where = stage === undefined ? '' : ` (stage=${stage})`;
  console.error(`[handleUploadLimitError] ${step} failed: ${category}${where}`);
}

/**
 * Re-checks Stripe for a paying customer the app has not seen yet. True when
 * a subscription was synced, so the caller should send them back to /upload.
 * Never throws: a failed lookup or sync leaves the person at the limit wall.
 */
async function syncActiveSubscription(owner: unknown): Promise<boolean> {
  let stage: SyncStage = 'setup';
  try {
    const database = getDatabase();
    const emailService = getDefaultEmailService();
    const usersService = new UsersService(
      new UsersRepository(database),
      emailService
    );

    stage = 'user_lookup';
    const user = await usersService.getUserById(owner as string);
    if (!user) {
      return false;
    }
    stage = 'subscription_lookup';
    const activeSubs = await SubscriptionService.findActiveStripeSubscriptions(
      user.email
    );
    if (activeSubs.length === 0) {
      return false;
    }
    stage = 'stripe_client';
    const stripe = getStripe();
    for (const sub of activeSubs) {
      stage = 'customer_lookup';
      const customer = (await stripe.customers.retrieve(
        sub.customer as string
      )) as StripeTypes.Customer;
      stage = 'subscription_write';
      await updateStoreSubscription(database, customer, sub);
    }
    return true;
  } catch (err) {
    logFailure('Subscription check', err, stage);
    return false;
  }
}

export const handleUploadLimitError = async (
  req: express.Request,
  response: express.Response,
  error?: Error | null
) => {
  const owner = response.locals.owner;
  const kind = determineLimitKind(error);

  const synced = owner ? await syncActiveSubscription(owner) : false;

  // Callers fire this without awaiting it, and an unhandled rejection exits the
  // process, so it must not throw. One response only: skip it if the headers
  // are already out, and never retry a redirect that failed.
  if (response.headersSent) {
    return;
  }
  try {
    response.redirect(synced ? '/upload' : `/limit?kind=${kind}`);
  } catch (err) {
    logFailure('Redirect', err);
    endWithGenericError(response);
  }
};

// The redirect threw before it could answer, and no caller writes after this
// handler, so the request would hang. End it once with a plain 500. Skipped if
// the failed redirect already got headers out; never throws.
function endWithGenericError(response: express.Response) {
  try {
    if (response.headersSent) {
      return;
    }
    response.status(500).send('Something went wrong. Please try again.');
  } catch (err) {
    logFailure('Fallback response', err);
  }
}
