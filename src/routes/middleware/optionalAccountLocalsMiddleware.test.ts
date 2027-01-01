import type { Request, Response } from 'express';
import { makeOptionalAccountLocalsMiddleware } from './optionalAuthMiddleware';
import { InMemoryUserPassRepository } from '../../data_layer/UserPassRepository';

const noDatabase = {} as never;

function makeReq(cookies: Record<string, string> = {}): Request {
  return { headers: {}, cookies } as unknown as Request;
}

function makeRes(): Response {
  return { locals: {} } as Response;
}

const signedInAuthService = {
  getUserFrom: async (token: string | undefined) =>
    token === 'valid'
      ? {
          owner: 7,
          email: 'learner@example.com',
          patreon: false,
          chat_consent_at: null,
        }
      : null,
  getSubscriptionState: async () => ({
    isSubscriber: false,
    subscriptionInfo: null,
  }),
  holdsUnprovenPlan: async () => false,
} as never;

describe('makeOptionalAccountLocalsMiddleware', () => {
  it('marks a signed-in pass holder as a subscriber and calls next', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 7,
      kind: 'unlimited',
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
      stripe_payment_intent_id: 'pi_pass',
    });
    const res = makeRes();
    const next = vi.fn();

    await makeOptionalAccountLocalsMiddleware(
      signedInAuthService,
      noDatabase,
      userPassRepo
    )(makeReq({ token: 'valid' }), res, next);

    expect(res.locals).toMatchObject({ owner: 7, subscriber: true });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('leaves a request with no session cookie without an owner and calls next', async () => {
    const res = makeRes();
    const next = vi.fn();

    await makeOptionalAccountLocalsMiddleware(
      signedInAuthService,
      noDatabase,
      new InMemoryUserPassRepository()
    )(makeReq(), res, next);

    expect(res.locals.owner).toBeUndefined();
    expect(res.locals.subscriber).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('goes on without an owner when the plan read fails, logging only the error class', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failingPlanAuthService = {
      getUserFrom: async () => ({
        owner: 7,
        email: 'learner@example.com',
        patreon: false,
        chat_consent_at: null,
      }),
      getSubscriptionState: async () => {
        throw new TypeError('select * from subscriptions where email = ?');
      },
    } as never;
    const res = makeRes();
    const next = vi.fn();

    await makeOptionalAccountLocalsMiddleware(
      failingPlanAuthService,
      noDatabase,
      new InMemoryUserPassRepository()
    )(makeReq({ token: 'valid' }), res, next);

    expect(res.locals.owner).toBeUndefined();
    expect(res.locals.email).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[account-locals] plan read failed', {
      name: 'TypeError',
    });
    warn.mockRestore();
  });
});
