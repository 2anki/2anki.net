import { expect, vi, type MockedFunction } from 'vitest';
import type express from 'express';

import { getDatabase } from '../data_layer';
import UsersService from '../services/UsersService';
import SubscriptionService from '../services/SubscriptionService';
import { getStripe, updateStoreSubscription } from '../lib/integrations/stripe';

// Shared by the *.limitOwnerFailure.test.ts caller tests. The vi.mock calls
// that stub UsersService, SubscriptionService, the stripe integration and
// getDatabase must stay in each test file (they are hoisted per file); this
// module only configures those stubs and holds the repeated helpers.

export const EMAIL = 'victim@example.com';
export const STRIPE_ID = 'cus_SECRET123';

export const leaky = (what: string) =>
  new Error(`${what} for ${EMAIL} (customer ${STRIPE_ID})`);

export function setUserLookup(impl: () => Promise<unknown>) {
  (
    UsersService as unknown as { prototype: { getUserById: unknown } }
  ).prototype.getUserById = vi.fn(impl);
}

// Everything is stubbed, so the work finishes in microtasks. A few event-loop
// turns let it and any unhandled-rejection report run, with no wall-clock wait.
export async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const mockedFindActive =
  SubscriptionService.findActiveStripeSubscriptions as MockedFunction<
    typeof SubscriptionService.findActiveStripeSubscriptions
  >;
const mockedUpdateStoreSubscription = updateStoreSubscription as MockedFunction<
  typeof updateStoreSubscription
>;
const stripeClient = { customers: { retrieve: vi.fn() } };

/** Neutral stubs: a free owner with an email and no active subscription. */
export function resetLimitOwnerMocks() {
  vi.mocked(getDatabase).mockReset();
  vi.mocked(getDatabase).mockReturnValue({} as never);
  setUserLookup(async () => ({ email: EMAIL }));
  mockedFindActive.mockReset();
  mockedFindActive.mockResolvedValue([]);
  stripeClient.customers.retrieve.mockReset();
  vi.mocked(getStripe).mockReset();
  vi.mocked(getStripe).mockReturnValue(stripeClient as never);
  mockedUpdateStoreSubscription.mockReset();
  mockedUpdateStoreSubscription.mockResolvedValue(undefined as never);
}

/** The owner has one active Stripe subscription that syncs cleanly. */
export function givenOneActiveSubscription() {
  setUserLookup(async () => ({ id: '1', email: EMAIL }));
  mockedFindActive.mockResolvedValue([
    { id: 'sub_1', customer: 'cus_1', status: 'active' } as never,
  ]);
  stripeClient.customers.retrieve.mockResolvedValue({ id: 'cus_1' });
  return {
    updateStoreSubscription: mockedUpdateStoreSubscription,
    retrieveCustomer: stripeClient.customers.retrieve,
  };
}

export function makeRes(overrides: Record<string, unknown> = {}) {
  return {
    locals: { owner: 42, subscriber: false, patreon: false },
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    contentType: vi.fn().mockReturnThis(),
    send: vi.fn(),
    json: vi.fn(),
    redirect: vi.fn(),
    ...overrides,
  } as unknown as express.Response & {
    status: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
    redirect: ReturnType<typeof vi.fn>;
  };
}

/** Collects unhandled rejections between start() and stop(). */
export function collectUnhandled() {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  return {
    unhandled,
    start: () => process.on('unhandledRejection', onUnhandled),
    stop: () => process.off('unhandledRejection', onUnhandled),
  };
}

type LogSpy = { mock: { calls: unknown[][] } };

// JSON.stringify turns an Error into {}, which would hide a logged raw error,
// so read message, stack and cause out explicitly. String() turns a plain
// object into [object Object], which would hide a logged { email } payload, so
// objects are serialised.
function describeLogged(arg: unknown): string {
  if (arg instanceof Error) {
    // The compile target predates Error.cause, so read it through a cast.
    const { cause } = arg as Error & { cause?: unknown };
    const causeText = cause === undefined ? '' : describeLogged(cause);
    return `${arg.message}\n${arg.stack}\n${causeText}`;
  }
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

export function loggedText(...spies: LogSpy[]) {
  return spies
    .flatMap((spy) => spy.mock.calls.flat())
    .map(describeLogged)
    .join('\n');
}

export function expectNothingSensitiveLogged(...spies: LogSpy[]) {
  const logged = loggedText(...spies);
  expect(logged).not.toContain(EMAIL);
  expect(logged).not.toContain(STRIPE_ID);
}
