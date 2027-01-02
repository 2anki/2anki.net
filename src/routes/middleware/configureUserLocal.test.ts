import { vi } from 'vitest';
import { configureUserLocal } from './configureUserLocal';
import { InMemoryAnonymousPassRepository } from '../../data_layer/AnonymousPassRepository';
import { InMemoryUserPassRepository } from '../../data_layer/UserPassRepository';
import type { Request, Response } from 'express';
import { ClaimPassFromTokenUseCase } from '../../usecases/passes/ClaimPassFromTokenUseCase';
import { ValidateAnonymousPassUseCase } from '../../usecases/checkout/ValidateAnonymousPassUseCase';
import { emailHash } from '../../lib/emailHash';

function makeRes(): Response {
  return { locals: {} } as Response;
}

function makeReq(
  headers: Record<string, string> = {},
  cookies: Record<string, string> = {}
): Request {
  return { headers, cookies } as unknown as Request;
}

const noOpAuthService = {
  getUserFrom: async () => null,
  getSubscriptionState: async () => ({
    isSubscriber: false,
    subscriptionInfo: null,
  }),
} as never;

const noDatabase = {} as never;

describe('configureUserLocal — anonymous pass token', () => {
  const now = new Date('2026-06-01T12:00:00Z');

  it('sets subscriber=true when a valid unexpired anonymous pass token is in X-Pass-Token header', async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    await anonRepo.insert({
      stripeSessionId: 'cs_valid',
      kind: '24h',
      expiresAt,
      paymentIntentId: 'pi_1',
    });

    const req = makeReq({ 'x-pass-token': 'cs_valid' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      noOpAuthService,
      noDatabase,
      anonRepo,
      now
    );

    expect(res.locals.subscriber).toBe(true);
    expect(res.locals.passKind).toBe('24h');
    expect(res.locals.anonymousPassId).toBe(1);
  });

  it('does not set subscriber=true for an expired anonymous pass token', async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const expiresAt = new Date(now.getTime() - 1000);
    await anonRepo.insert({
      stripeSessionId: 'cs_expired',
      kind: '24h',
      expiresAt,
      paymentIntentId: 'pi_2',
    });

    const req = makeReq({ 'x-pass-token': 'cs_expired' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      noOpAuthService,
      noDatabase,
      anonRepo,
      now
    );

    expect(res.locals.subscriber).toBeUndefined();
    expect(res.locals.anonymousPassId).toBeUndefined();
  });

  it('does not set subscriber=true when no X-Pass-Token header is present', async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();

    const req = makeReq();
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      noOpAuthService,
      noDatabase,
      anonRepo,
      now
    );

    expect(res.locals.subscriber).toBeUndefined();
  });
});

describe('configureUserLocal — planSource', () => {
  const now = new Date('2026-06-01T12:00:00Z');
  const futureExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  function makeAuthService(opts: {
    patreon: boolean;
    isSubscriber: boolean;
    holdsUnprovenPlan?: boolean;
  }) {
    return {
      getUserFrom: async () => ({
        owner: 1,
        email: 'learner@example.com',
        patreon: opts.patreon,
        chat_consent_at: null,
      }),
      getSubscriptionState: async () => ({
        isSubscriber: opts.isSubscriber,
        subscriptionInfo: null,
      }),
      holdsUnprovenPlan: async () => opts.holdsUnprovenPlan === true,
    } as never;
  }

  it("sets planSource 'apple' for an active apple:-prefixed unlimited pass with no Stripe sub", async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: 'unlimited',
      expires_at: futureExpiry,
      stripe_payment_intent_id: 'apple:txn_123',
    });

    const req = makeReq({}, { token: 't' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      makeAuthService({ patreon: false, isSubscriber: false }),
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo
    );

    expect(res.locals.subscriber).toBe(true);
    expect(res.locals.planSource).toBe('apple');
  });

  const DAY_MS = 24 * 60 * 60 * 1000;

  const localsFor = async (
    userPassRepo: InMemoryUserPassRepository,
    holdsUnprovenPlan = false
  ) => {
    const res = makeRes();
    await configureUserLocal(
      makeReq({}, { token: 't' }),
      res,
      makeAuthService({
        patreon: false,
        isSubscriber: false,
        holdsUnprovenPlan,
      }),
      noDatabase,
      new InMemoryAnonymousPassRepository(),
      now,
      undefined,
      userPassRepo
    );
    return res.locals;
  };

  it('opens the Semester Pass renewal for a holder in the final week', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 4 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });

    const locals = await localsFor(userPassRepo);

    expect(locals.semesterRenewalOpen).toBe(true);
    expect(locals.semesterRenewalNeedsConfirmedEmail).toBe(false);
  });

  it('says the renewal needs a confirmed email when a plan the account has not proven is billed to the address', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 4 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });

    const locals = await localsFor(userPassRepo, true);

    expect(locals.semesterRenewalOpen).toBe(true);
    expect(locals.semesterRenewalNeedsConfirmedEmail).toBe(true);
  });

  const localsWithProofSpy = async (
    userPassRepo: InMemoryUserPassRepository,
    isSubscriber: boolean
  ) => {
    const holdsUnprovenPlan = vi.fn().mockResolvedValue(true);
    const authService = {
      getUserFrom: async () => ({
        owner: 1,
        email: 'learner@example.com',
        patreon: false,
        chat_consent_at: null,
      }),
      getSubscriptionState: async () => ({
        isSubscriber: isSubscriber,
        subscriptionInfo: null,
      }),
      holdsUnprovenPlan,
    } as never;
    const res = makeRes();
    await configureUserLocal(
      makeReq({}, { token: 't' }),
      res,
      authService,
      noDatabase,
      new InMemoryAnonymousPassRepository(),
      now,
      undefined,
      userPassRepo
    );
    return { locals: res.locals, holdsUnprovenPlan };
  };

  it('does not read the address proof outside the renewal window', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 30 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });

    const { locals, holdsUnprovenPlan } = await localsWithProofSpy(
      userPassRepo,
      false
    );

    expect(holdsUnprovenPlan).not.toHaveBeenCalled();
    expect(locals.semesterRenewalNeedsConfirmedEmail).toBe(false);
  });

  it('does not read the address proof for a subscriber', async () => {
    const { locals, holdsUnprovenPlan } = await localsWithProofSpy(
      new InMemoryUserPassRepository(),
      true
    );

    expect(holdsUnprovenPlan).not.toHaveBeenCalled();
    expect(locals.semesterRenewalNeedsConfirmedEmail).toBeUndefined();
  });

  it('reads the address proof once for a Semester Pass holder in the final week', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 4 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });

    const { holdsUnprovenPlan } = await localsWithProofSpy(userPassRepo, false);

    expect(holdsUnprovenPlan).toHaveBeenCalledTimes(1);
    expect(holdsUnprovenPlan).toHaveBeenCalledWith(
      noDatabase,
      'learner@example.com'
    );
  });

  it('keeps the renewal closed with more than a week left', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 30 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });

    const locals = await localsFor(userPassRepo);

    expect(locals.semesterRenewalOpen).toBe(false);
  });

  it('keeps the renewal closed while an Apple-billed pass runs beside the Semester Pass', async () => {
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '120d',
      expires_at: new Date(now.getTime() + 4 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });
    userPassRepo.seed({
      user_id: 1,
      kind: 'unlimited',
      expires_at: new Date(now.getTime() + 2 * DAY_MS),
      stripe_payment_intent_id: 'apple:txn_overlap',
    });

    const locals = await localsFor(userPassRepo);

    expect(locals.passKind).toBe('120d');
    expect(locals.semesterRenewalOpen).toBe(false);
  });

  it("sets planSource 'stripe' when an active Stripe sub exists even if a pass is present", async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: 'unlimited',
      expires_at: futureExpiry,
      stripe_payment_intent_id: 'apple:txn_123',
    });

    const req = makeReq({}, { token: 't' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      makeAuthService({ patreon: true, isSubscriber: true }),
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo
    );

    expect(res.locals.subscriber).toBe(true);
    expect(res.locals.planSource).toBe('stripe');
  });

  it("sets planSource 'lifetime' for a patreon-only user with no sub and no pass", async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();

    const req = makeReq({}, { token: 't' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      makeAuthService({ patreon: true, isSubscriber: false }),
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo
    );

    expect(res.locals.planSource).toBe('lifetime');
  });

  it('sets planSource null for a non-apple 24h pass with no sub and no patreon', async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();
    userPassRepo.seed({
      user_id: 1,
      kind: '24h',
      expires_at: futureExpiry,
      stripe_payment_intent_id: 'pi_stripe_daypass',
    });

    const req = makeReq({}, { token: 't' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      makeAuthService({ patreon: false, isSubscriber: false }),
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo
    );

    expect(res.locals.subscriber).toBe(true);
    expect(res.locals.planSource).toBeNull();
  });

  it('sets planSource null for a signed-in free user with no sub, no pass and no patreon', async () => {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();

    const req = makeReq({}, { token: 't' });
    const res = makeRes();

    await configureUserLocal(
      req,
      res,
      makeAuthService({ patreon: false, isSubscriber: false }),
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo
    );

    expect(res.locals.subscriber).toBe(false);
    expect(res.locals.planSource).toBeNull();
  });

  it.each([
    ['24h', 1],
    ['7d', 7],
    ['120d', 120],
  ] as const)(
    'sends the %s kind and no plan source for a dated pass bought in the app',
    async (kind, days) => {
      const expiresAt = new Date(now.getTime() + days * DAY_MS);
      const userPassRepo = new InMemoryUserPassRepository();
      userPassRepo.seed({
        user_id: 1,
        kind,
        expires_at: expiresAt,
        stripe_payment_intent_id: 'apple:2000000123456789',
      });

      expect(await localsFor(userPassRepo)).toMatchObject({
        subscriber: true,
        passKind: kind,
        passExpiresAt: expiresAt.toISOString(),
        planSource: null,
      });
    }
  );
});

describe('configureUserLocal — Auto Sync comp grant', () => {
  function authServiceFor(ankifyAccess: boolean | undefined) {
    return {
      getUserFrom: async () => ({
        owner: 1,
        email: 'learner@example.com',
        patreon: false,
        ankify_access: ankifyAccess,
        chat_consent_at: null,
      }),
      getSubscriptionState: async () => ({
        isSubscriber: false,
        subscriptionInfo: null,
      }),
      holdsUnprovenPlan: async () => false,
    } as never;
  }

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    'sets ankify_access %s from the account as %s',
    async (stored, expected) => {
      const res = makeRes();

      await configureUserLocal(
        makeReq({}, { token: 't' }),
        res,
        authServiceFor(stored),
        noDatabase,
        new InMemoryAnonymousPassRepository(),
        new Date('2026-06-01T12:00:00Z'),
        undefined,
        new InMemoryUserPassRepository()
      );

      expect(res.locals.ankify_access).toBe(expected);
    }
  );
});

describe('configureUserLocal — pass bought before signing up', () => {
  const now = new Date('2026-10-22T00:30:00Z');
  const signedIn = {
    getUserFrom: async () => ({
      owner: 29,
      email: 'buyer@example.com',
      patreon: false,
      chat_consent_at: null,
    }),
    getSubscriptionState: async () => ({
      isSubscriber: false,
      subscriptionInfo: null,
    }),
  } as never;

  function build() {
    const anonRepo = new InMemoryAnonymousPassRepository();
    const userPassRepo = new InMemoryUserPassRepository();
    const claimPass = new ClaimPassFromTokenUseCase(
      new ValidateAnonymousPassUseCase(anonRepo),
      anonRepo,
      userPassRepo,
      { record: vi.fn() }
    );
    return { anonRepo, userPassRepo, claimPass };
  }

  async function seedActivePass(anonRepo: InMemoryAnonymousPassRepository) {
    const { pass } = await anonRepo.insert({
      stripeSessionId: 'cs_bought_anon',
      kind: '24h',
      expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      paymentIntentId: 'pi_bought_anon',
      buyerEmailHash: emailHash('buyer@example.com'),
    });
    await anonRepo.activate(
      pass.id,
      new Date(now.getTime() - 3 * 60 * 1000),
      new Date(now.getTime() + 23 * 60 * 60 * 1000)
    );
    return pass;
  }

  it.each(['x-pass-claim', 'x-pass-token'])(
    'claims the pass for the new account from %s and treats the request as paying',
    async (header) => {
      const { anonRepo, userPassRepo, claimPass } = build();
      const pass = await seedActivePass(anonRepo);
      const res = makeRes();

      await configureUserLocal(
        makeReq({ [header]: 'cs_bought_anon' }, { token: 't' }),
        res,
        signedIn,
        noDatabase,
        anonRepo,
        now,
        undefined,
        userPassRepo,
        claimPass
      );

      expect(res.locals.subscriber).toBe(true);
      expect(res.locals.passKind).toBe('24h');
      expect(res.locals.passExpiresAt).toBe(
        new Date(now.getTime() + 23 * 60 * 60 * 1000).toISOString()
      );
      expect(res.locals.anonymousPassId).toBeUndefined();
      expect((await anonRepo.findById(pass.id))?.claimed_by_user_id).toBe(29);
    }
  );

  it('keeps a pass another account claimed and leaves this one free', async () => {
    const { anonRepo, userPassRepo, claimPass } = build();
    const pass = await seedActivePass(anonRepo);
    await anonRepo.claim(pass.id, 7);
    const res = makeRes();

    await configureUserLocal(
      makeReq({ 'x-pass-claim': 'cs_bought_anon' }, { token: 't' }),
      res,
      signedIn,
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo,
      claimPass
    );

    expect(res.locals.subscriber).toBe(false);
    expect((await anonRepo.findById(pass.id))?.claimed_by_user_id).toBe(7);
  });

  it('ignores the claim header without an account, so a page view starts no pass clock', async () => {
    const { anonRepo, userPassRepo, claimPass } = build();
    const { pass } = await anonRepo.insert({
      stripeSessionId: 'cs_not_started',
      kind: '24h',
      expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      paymentIntentId: 'pi_not_started',
    });
    const res = makeRes();

    await configureUserLocal(
      makeReq({ 'x-pass-claim': 'cs_not_started' }),
      res,
      noOpAuthService,
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo,
      claimPass
    );

    expect(res.locals.subscriber).toBeUndefined();
    expect((await anonRepo.findById(pass.id))?.activated_at).toBeNull();
  });

  it('still answers the request when the claim fails', async () => {
    const { anonRepo, userPassRepo, claimPass } = build();
    await seedActivePass(anonRepo);
    vi.spyOn(userPassRepo, 'upsertWithAbsoluteExpiry').mockRejectedValue(
      new Error('db down')
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = makeRes();

    await configureUserLocal(
      makeReq({ 'x-pass-claim': 'cs_bought_anon' }, { token: 't' }),
      res,
      signedIn,
      noDatabase,
      anonRepo,
      now,
      undefined,
      userPassRepo,
      claimPass
    );

    expect(res.locals.owner).toBe(29);
    expect(res.locals.subscriber).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith(
      '[pass] session claim failed',
      expect.any(Error)
    );
    errorSpy.mockRestore();
  });
});

describe('configureUserLocal — chat consent follows the chosen AI provider', () => {
  const consentAt = new Date('2026-12-01T10:00:00Z');

  function authServiceFor(
    chatConsentProvider: string | null,
    aiProvider: string | null
  ) {
    return {
      getUserFrom: async () => ({
        owner: 1,
        email: 'learner@example.com',
        patreon: false,
        chat_consent_at: consentAt,
        chat_consent_provider: chatConsentProvider,
        ai_provider: aiProvider,
      }),
      getSubscriptionState: async () => ({
        isSubscriber: false,
        subscriptionInfo: null,
      }),
      holdsUnprovenPlan: async () => false,
    } as never;
  }

  async function chatConsentAtFor(
    chatConsentProvider: string | null,
    aiProvider: string | null
  ) {
    const res = makeRes();
    await configureUserLocal(
      makeReq({}, { token: 't' }),
      res,
      authServiceFor(chatConsentProvider, aiProvider),
      noDatabase,
      new InMemoryAnonymousPassRepository(),
      new Date('2026-12-02T12:00:00Z'),
      undefined,
      new InMemoryUserPassRepository()
    );
    return res.locals.chat_consent_at;
  }

  it.each([
    ['an existing consent with no choice', null, null],
    ['an existing consent with Anthropic chosen', null, 'anthropic'],
    ['an Anthropic consent with Anthropic chosen', 'anthropic', 'anthropic'],
    ['an OpenAI consent with OpenAI chosen', 'openai', 'openai'],
  ])('keeps %s', async (_label, chatConsentProvider, aiProvider) => {
    expect(await chatConsentAtFor(chatConsentProvider, aiProvider)).toBe(
      consentAt
    );
  });

  it.each([
    ['an existing consent with OpenAI chosen', null, 'openai'],
    ['an Anthropic consent with OpenAI chosen', 'anthropic', 'openai'],
    ['an OpenAI consent with no choice', 'openai', null],
  ])('asks again for %s', async (_label, chatConsentProvider, aiProvider) => {
    expect(await chatConsentAtFor(chatConsentProvider, aiProvider)).toBeNull();
  });
});
