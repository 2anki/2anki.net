import { vi, type Mock, type MockedClass } from 'vitest';
import express from 'express';
import { inspect } from 'node:util';
import Stripe from 'stripe';

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
    subscriptions: {
      retrieve: vi.fn(),
      cancel: vi.fn(),
      update: vi.fn(),
    },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/SubscriptionService', () => {
  class SubscriptionNotOwnedError extends Error {
    constructor() {
      super('Subscription not found');
      this.name = 'SubscriptionNotOwnedError';
    }
  }
  return {
    __esModule: true,
    SubscriptionNotOwnedError,
    default: {
      cancelUserSubscriptions: vi.fn(),
      cancelSubscriptionById: vi.fn(),
      findRecentStripeSubscriptions: vi.fn(),
      getUserActiveSubscriptions: vi.fn().mockResolvedValue([]),
      resumeSubscription: vi.fn(),
    },
  };
});

vi.mock('../lib/misc/hashToken', () => ({
  __esModule: true,
  default: vi.fn().mockReturnValue('hashed-token'),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    getPlanInputs: async () => ({
      passes: [],
      subscriptions: [],
      patreon: false,
      ankifyAccess: false,
    }),
    sumActiveCredits: async () => 250,
    sumActivePurchasedCredits: async () => 250,
    activeGrantWindow: async () => ({
      windowStart: new Date('2026-11-20T00:00:00.000Z'),
      windowEnd: new Date('2027-02-18T00:00:00.000Z'),
    }),
    activeGrantsLeft: async () => [
      {
        id: 1,
        expiresAt: new Date('2027-02-18T00:00:00.000Z'),
        creditsLeft: 250,
      },
    ],
    userCostSince: async () => 0,
    userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
  }),
}));

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: vi.fn().mockResolvedValue(false),
}));

const mockGetById = vi.fn().mockResolvedValue({ patreon: false });

vi.mock('../data_layer/UsersRepository', () => {
  return {
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        setSignupCountryIfMissing: vi.fn().mockResolvedValue(undefined),
        getSignupCountry: vi.fn().mockResolvedValue(null),
        getById: mockGetById,
        getCardUsage: vi.fn().mockResolvedValue({ cards_used: 0 }),
        getPrintUsage: vi
          .fn()
          .mockResolvedValue({ prints_used: 0, month_started_at: null }),
        updateName: vi.fn().mockResolvedValue(undefined),
      };
    }),
  };
});

vi.mock('../data_layer/UserPassRepository', async () => {
  const actual = await vi.importActual<
    typeof import('../data_layer/UserPassRepository')
  >('../data_layer/UserPassRepository');
  return {
    ...actual,
    __esModule: true,
    default: vi.fn().mockImplementation(function () {
      return {
        findActive: vi.fn().mockResolvedValue(null),
      };
    }),
  };
});

import UsersController from './UsersControllers';
import UsersRepositoryClass from '../data_layer/UsersRepository';
import UsersService from '../services/UsersService';
import AuthenticationService from '../services/AuthenticationService';
import SubscriptionService from '../services/SubscriptionService';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import NotionRepository from '../data_layer/NotionRespository';
import {
  SESSION_MAX_AGE_MS,
  clearSessionCookieOptions,
} from '../shared/session';
import { track } from '../services/events/track';
import { getFeatureFlag } from '../lib/featureFlags/getFeatureFlag';
import { retiredPassword } from '../lib/User/retiredPassword';
import {
  magicLinkBindingCookieName,
  magicLinkBindingFor,
} from '../lib/auth/magicLinkBinding';

const trackMock = track as Mock;

const magicTokenLookups = (claim: Mock) => ({
  peekMagicToken: claim,
  consumeMagicToken: claim,
  findSpentMagicTokenOwner: vi.fn().mockResolvedValue(null),
});

const boundTo = (token: string) => ({
  [magicLinkBindingCookieName()]: magicLinkBindingFor(token),
});

beforeEach(() => {
  vi.stubEnv('THE_HASHING_SECRET', 'controller-test-secret');
});

const SAMPLE_PW = '12345678';

const buildRes = () => {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const cookie = vi.fn();
  return { json, status, cookie } as unknown as express.Response & {
    json: Mock;
    status: Mock;
    cookie: Mock;
  };
};

const buildController = (overrides?: {
  getUserFrom?: Mock;
  register?: Mock;
  getHashPassword?: Mock;
  newJWTToken?: Mock;
  persistToken?: Mock;
  updateLastLoginAt?: Mock;
}) => {
  const mockUser = { id: 1, email: 'test@example.com' };
  const userService = {
    getUserFrom:
      overrides?.getUserFrom ??
      vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
    register: overrides?.register ?? vi.fn().mockResolvedValue([{ id: 1 }]),
    updateLastLoginAt:
      overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
  } as unknown as UsersService;
  const authService = {
    getHashPassword:
      overrides?.getHashPassword ?? vi.fn().mockReturnValue('hashed'),
    newJWTToken: overrides?.newJWTToken ?? vi.fn().mockResolvedValue('jwt-tok'),
    persistToken:
      overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    isValidLogin: vi.fn().mockReturnValue(true),
  } as unknown as AuthenticationService;
  const controller = new UsersController(
    userService,
    authService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>
  );
  return { controller, userService, authService };
};

describe('UsersController.register', () => {
  beforeEach(() => {
    trackMock.mockClear();
  });

  it('emits account_created keyed to the new user id and the request anonymous id on success', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: {
        email: 'jane.doe@example.com',
        password: SAMPLE_PW,
        source: '/notion-to-anki',
      },
      query: {},
      cookies: { anon_id: 'anon-abc-123', cookie_consent: 'granted' },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      '/notion-to-anki',
      expect.objectContaining({
        method: 'password',
        anonymousId: 'anon-abc-123',
      })
    );
  });

  it('creates the account but keeps the anonymous id off account_created when the visitor declined', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: { anon_id: 'anon-abc-123', cookie_consent: 'denied' },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      null,
      expect.objectContaining({ method: 'password', anonymousId: null })
    );
  });

  it('forwards the GA client id and session id to register when tracking is allowed', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: {
        cookie_consent: 'granted',
        _ga: 'GA1.1.1234567890.987654321',
        _ga_X6K69TY3EX: 'GS1.1.1744000000.5.1.1744000100.0.0.0',
      },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      null,
      expect.objectContaining({
        method: 'password',
        gaClientId: '1234567890.987654321',
        gaSessionId: '1744000000',
      })
    );
  });

  it('emits signup_origin and signup_referrer from the first_touch cookie', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: {
        anon_id: 'anon-abc-123',
        cookie_consent: 'granted',
        first_touch: JSON.stringify({
          landingPath: '/pdf-to-anki',
          referrer: 'chatgpt.com',
        }),
      },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      '/pdf-to-anki',
      expect.objectContaining({
        method: 'password',
        anonymousId: 'anon-abc-123',
        referrer: 'chatgpt.com',
      })
    );
  });

  it('stores only the share route prefix when the first touch was a share link with doubled slashes', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: {
        first_touch: JSON.stringify({
          landingPath: '//S/0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10',
        }),
      },
    } as unknown as express.Request;

    await controller.register(req, buildRes(), vi.fn());

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      '/s/',
      expect.objectContaining({ method: 'password' })
    );
  });

  it('prefers the first_touch cookie over the legacy source field', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: {
        email: 'jane.doe@example.com',
        password: SAMPLE_PW,
        source: '/notion-to-anki',
      },
      query: {},
      cookies: {
        first_touch: JSON.stringify({ landingPath: '/markdown-to-anki' }),
      },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      '/markdown-to-anki',
      expect.objectContaining({ method: 'password', anonymousId: null })
    );
  });

  it('emits account_created with a null anonymous id when no anon_id cookie is present', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(String),
      null,
      expect.objectContaining({ method: 'password', anonymousId: null })
    );
  });

  it('does not emit account_created when the email is already registered', async () => {
    const getUserFrom = vi
      .fn()
      .mockResolvedValue({ id: 1, email: 'taken@example.com' });
    const register = vi.fn();
    const { controller } = buildController({ getUserFrom, register });
    const req = {
      body: { email: 'taken@example.com', password: SAMPLE_PW },
      cookies: { anon_id: 'anon-abc-123' },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(trackMock).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('rejects requests missing both email and password with 400', async () => {
    const { controller } = buildController();
    const req = { body: {} } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringMatching(/email and password/i),
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects requests missing only the password with 400', async () => {
    const { controller } = buildController();
    const req = { body: { email: 'a@b.com' } } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('auto-logs in the user after registration and sets a JWT cookie', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const newJWTToken = vi.fn().mockResolvedValue('jwt-reg-tok');
    const persistToken = vi.fn().mockResolvedValue(undefined);
    const updateLastLoginAt = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildController({
      register,
      newJWTToken,
      persistToken,
      updateLastLoginAt,
    });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledTimes(1);
    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'jwt-reg-tok',
      expect.objectContaining({
        maxAge: SESSION_MAX_AGE_MS,
        httpOnly: true,
        sameSite: 'lax',
      })
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'ok' });
    expect(res.json.mock.calls[0][0]).not.toHaveProperty('token');
    expect(next).not.toHaveBeenCalled();
  });

  it('still accepts a name when older clients send one', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: {
        email: 'alex@example.com',
        password: SAMPLE_PW,
        name: 'Alex',
      },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      'Alex',
      'hashed',
      'alex@example.com',
      null,
      expect.objectContaining({ method: 'password' })
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('persists signup_origin when source matches an allowed landing path', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: {
        email: 'al@example.com',
        password: SAMPLE_PW,
        source: '/notion-to-anki',
      },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      'hashed',
      'al@example.com',
      '/notion-to-anki',
      expect.objectContaining({ method: 'password' })
    );
  });

  it('drops the signup_origin to null when source fails the allowlist regex', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: {
        email: 'al@example.com',
        password: SAMPLE_PW,
        source: '<script>alert(1)</script>',
      },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      'hashed',
      'al@example.com',
      null,
      expect.objectContaining({ method: 'password' })
    );
  });

  it('returns 400 when the email is already registered', async () => {
    const getUserFrom = vi
      .fn()
      .mockResolvedValue({ id: 1, email: 'taken@example.com' });
    const register = vi.fn();
    const { controller } = buildController({ getUserFrom, register });
    const req = {
      body: { email: 'taken@example.com', password: SAMPLE_PW },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message:
        'An account with this email already exists. Try logging in instead.',
    });
  });
});

describe('UsersController.verifyEmail', () => {
  const buildVerifyEmailController = (overrides?: {
    consumeEmailVerificationToken?: Mock;
    markEmailVerified?: Mock;
    authGetUserFrom?: Mock;
  }) => {
    const userService = {
      consumeEmailVerificationToken:
        overrides?.consumeEmailVerificationToken ??
        vi.fn().mockResolvedValue(null),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
    } as unknown as UsersService;
    const authService = {
      getUserFrom:
        overrides?.authGetUserFrom ?? vi.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService };
  };

  const buildVerifyEmailRes = () => {
    const redirect = vi.fn();
    return { redirect } as unknown as express.Response & {
      redirect: Mock;
    };
  };

  it('redirects to /login?verified=1 when the verify_email token is valid and user is unauthenticated', async () => {
    const consumeEmailVerificationToken = vi
      .fn()
      .mockResolvedValue({ userId: 7, purpose: 'verify_email' });
    const markEmailVerified = vi.fn().mockResolvedValue(1);
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken,
      markEmailVerified,
    });
    const req = {
      params: { token: 'valid-verify-tok' },
      cookies: {},
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();

    await controller.verifyEmail(req, res, next);

    expect(markEmailVerified).toHaveBeenCalledWith('7', 'email_link');
    expect(res.redirect).toHaveBeenCalledWith('/login?verified=1');
  });

  it('redirects to /account?verified=1 when the token is valid and user is authenticated', async () => {
    const consumeEmailVerificationToken = vi
      .fn()
      .mockResolvedValue({ userId: 7, purpose: 'verify_email' });
    const markEmailVerified = vi.fn().mockResolvedValue(false);
    const authGetUserFrom = vi.fn().mockResolvedValue({ id: 7 });
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken,
      markEmailVerified,
      authGetUserFrom,
    });
    const req = {
      params: { token: 'valid-verify-tok' },
      cookies: { token: 'session' },
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();

    await controller.verifyEmail(req, res, next);

    expect(markEmailVerified).toHaveBeenCalledWith('7', 'email_link');
    expect(res.redirect).toHaveBeenCalledWith('/account?verified=1');
  });

  it('sends a signed-in clicker to /login?verified=1 when the confirmation ended their session', async () => {
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken: vi
        .fn()
        .mockResolvedValue({ userId: 7, purpose: 'verify_email' }),
      markEmailVerified: vi.fn().mockResolvedValue(true),
      authGetUserFrom: vi.fn().mockResolvedValue({ id: 7 }),
    });
    const res = buildVerifyEmailRes();

    await controller.verifyEmail(
      {
        params: { token: 'valid-verify-tok' },
        cookies: { token: 'session' },
      } as unknown as express.Request,
      res,
      vi.fn()
    );

    expect(res.redirect).toHaveBeenCalledWith('/login?verified=1');
  });

  it('keeps a clicker signed in to another account on /account?verified=1', async () => {
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken: vi
        .fn()
        .mockResolvedValue({ userId: 7, purpose: 'verify_email' }),
      markEmailVerified: vi.fn().mockResolvedValue(true),
      authGetUserFrom: vi.fn().mockResolvedValue({ id: 9 }),
    });
    const res = buildVerifyEmailRes();

    await controller.verifyEmail(
      {
        params: { token: 'valid-verify-tok' },
        cookies: { token: 'session' },
      } as unknown as express.Request,
      res,
      vi.fn()
    );

    expect(res.redirect).toHaveBeenCalledWith('/account?verified=1');
  });

  it('redirects to /login?verify_error=expired when token is invalid and user is unauthenticated', async () => {
    const { controller } = buildVerifyEmailController();
    const req = {
      params: { token: 'bad-tok' },
      cookies: {},
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();

    await controller.verifyEmail(req, res, next);

    expect(res.redirect).toHaveBeenCalledWith('/login?verify_error=expired');
  });

  it('redirects to /account?verify_error=expired when token is invalid and user is authenticated', async () => {
    const authGetUserFrom = vi.fn().mockResolvedValue({ id: 7 });
    const { controller } = buildVerifyEmailController({ authGetUserFrom });
    const req = {
      params: { token: 'bad-tok' },
      cookies: { token: 'session' },
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();

    await controller.verifyEmail(req, res, next);

    expect(res.redirect).toHaveBeenCalledWith('/account?verify_error=expired');
  });

  it('redirects to /login?verify_error=expired for non-verify_email purpose tokens when unauthenticated', async () => {
    const consumeEmailVerificationToken = vi
      .fn()
      .mockResolvedValue({ userId: 7, purpose: 'login' });
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken,
    });
    const req = {
      params: { token: 'login-tok' },
      cookies: {},
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();

    await controller.verifyEmail(req, res, next);

    expect(res.redirect).toHaveBeenCalledWith('/login?verify_error=expired');
  });

  it('logs the error and forwards it to next() when verification throws', async () => {
    const dbError = new Error('Database connection failed');
    const consumeEmailVerificationToken = vi.fn().mockRejectedValue(dbError);
    const { controller } = buildVerifyEmailController({
      consumeEmailVerificationToken,
    });
    const req = {
      params: { token: 'valid-tok' },
      cookies: {},
    } as unknown as express.Request;
    const res = buildVerifyEmailRes();
    const next = vi.fn();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    try {
      await controller.verifyEmail(req, res, next);

      expect(consoleError).toHaveBeenCalledWith(
        'Email verification failed:',
        dbError
      );
      expect(next).toHaveBeenCalledWith(dbError);
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe('UsersController.requestMagicLink', () => {
  const STARTED = { token: 'a'.repeat(128), suppressed: false };
  const buildMagicController = (overrides?: { startMagicLink?: Mock }) => {
    const userService = {
      startMagicLink:
        overrides?.startMagicLink ?? vi.fn().mockResolvedValue(STARTED),
    } as unknown as UsersService;
    const authService = {} as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService };
  };

  it('returns 200 for a valid email and purpose', async () => {
    const { controller } = buildMagicController();
    const req = {
      body: { email: 'al@example.com', purpose: 'login' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ message: 'ok' });
  });

  it('defaults purpose to login when not provided', async () => {
    const startMagicLink = vi.fn().mockResolvedValue(STARTED);
    const { controller } = buildMagicController({ startMagicLink });
    const req = {
      body: { email: 'al@example.com' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(startMagicLink).toHaveBeenCalledWith(
      'al@example.com',
      'login',
      null,
      undefined,
      expect.objectContaining({ anonymousId: null })
    );
  });

  it.each([
    ['granted', 'anon-magic'],
    ['denied', null],
  ])(
    'hands the magic-link sign-up the anon id only when consent is %s',
    async (consent, expectedAnonymousId) => {
      const startMagicLink = vi.fn().mockResolvedValue(STARTED);
      const { controller } = buildMagicController({ startMagicLink });
      const req = {
        body: { email: 'al@example.com', purpose: 'login' },
        cookies: { anon_id: 'anon-magic', cookie_consent: consent },
      } as unknown as express.Request;

      await controller.requestMagicLink(req, buildRes(), vi.fn());

      expect(startMagicLink).toHaveBeenCalledWith(
        'al@example.com',
        'login',
        null,
        undefined,
        expect.objectContaining({ anonymousId: expectedAnonymousId })
      );
    }
  );

  it('forwards a validated relative redirect to the service', async () => {
    const startMagicLink = vi.fn().mockResolvedValue(STARTED);
    const { controller } = buildMagicController({ startMagicLink });
    const req = {
      body: { email: 'al@example.com', purpose: 'login', redirect: '/upload' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(startMagicLink).toHaveBeenCalledWith(
      'al@example.com',
      'login',
      null,
      '/upload',
      expect.objectContaining({ anonymousId: null })
    );
  });

  it('drops an unsafe redirect before calling the service', async () => {
    const startMagicLink = vi.fn().mockResolvedValue(STARTED);
    const { controller } = buildMagicController({ startMagicLink });
    const req = {
      body: {
        email: 'al@example.com',
        purpose: 'login',
        redirect: 'https://evil.example',
      },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(startMagicLink).toHaveBeenCalledWith(
      'al@example.com',
      'login',
      null,
      undefined,
      expect.objectContaining({ anonymousId: null })
    );
  });

  it('returns 400 when email is missing', async () => {
    const { controller } = buildMagicController();
    const req = { body: { purpose: 'login' } } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 for an invalid purpose', async () => {
    const { controller } = buildMagicController();
    const req = {
      body: { email: 'al@example.com', purpose: 'evil' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ message: 'Invalid purpose' });
  });

  it('returns 200 with suppressed flag when the address is on the suppression list', async () => {
    const startMagicLink = vi
      .fn()
      .mockResolvedValue({ ...STARTED, suppressed: true });
    const { controller } = buildMagicController({ startMagicLink });
    const req = {
      body: { email: 'blocked@example.com', purpose: 'login' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      message: 'suppressed',
      suppressed: true,
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('forwards a failed suppression lookup to next() so ErrorHandler can surface it', async () => {
    const lookupError = new Error('suppression lookup failed');
    const startMagicLink = vi.fn().mockRejectedValue(lookupError);
    const { controller } = buildMagicController({ startMagicLink });
    const req = {
      body: { email: 'al@example.com', purpose: 'login' },
    } as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.requestMagicLink(req, res, next);

    expect(next).toHaveBeenCalledWith(lookupError);
    expect(res.status).not.toHaveBeenCalledWith(200);
  });
});

describe('UsersController.verifyMagicLink — session order', () => {
  it('confirms the address before it creates the new session', async () => {
    const order: string[] = [];
    const userService = {
      ...magicTokenLookups(
        vi.fn().mockResolvedValue({ userId: 5, purpose: 'login' })
      ),
      getUserById: vi
        .fn()
        .mockResolvedValue({ id: 5, email: 'al@example.com' }),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return 1;
      }),
    } as unknown as UsersService;
    const authService = {
      newJWTToken: vi.fn().mockResolvedValue('jwt-order'),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const json = vi.fn();
    const res = {
      json,
      status: vi.fn().mockReturnValue({ json }),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
    } as unknown as express.Response;

    await controller.verifyMagicLink(
      {
        params: { token: 'valid-tok' },
        cookies: boundTo('valid-tok'),
      } as unknown as express.Request,
      res,
      vi.fn()
    );

    expect(order).toEqual(['confirmed', 'session']);
  });
});

describe('UsersController.verifyMagicLink', () => {
  const buildVerifyController = (overrides?: {
    verifyMagicToken?: Mock;
    getUserById?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    markEmailVerified?: Mock;
  }) => {
    const userService = {
      ...magicTokenLookups(
        overrides?.verifyMagicToken ?? vi.fn().mockResolvedValue(null)
      ),
      getUserById:
        overrides?.getUserById ??
        vi.fn().mockResolvedValue({ id: 1, email: 'al@example.com' }),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
    } as unknown as UsersService;
    const authService = {
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('jwt-token-abc'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService, authService };
  };

  const buildVerifyRes = () => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    return {
      json,
      status,
      cookie,
      clearCookie,
    } as unknown as express.Response & {
      json: Mock;
      status: Mock;
      cookie: Mock;
    };
  };

  it('returns 400 for an invalid token', async () => {
    const { controller } = buildVerifyController();
    const req = {
      params: { token: 'bad-token' },
      cookies: boundTo('bad-token'),
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      message: 'This link is invalid or has expired.',
      code: 'expired',
    });
  });

  it('sets a JWT cookie and keeps the token out of the body for a login purpose', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 5, purpose: 'login' });
    const newJWTToken = vi.fn().mockResolvedValue('jwt-login-tok');
    const persistToken = vi.fn().mockResolvedValue(undefined);
    const updateLastLoginAt = vi.fn().mockResolvedValue(undefined);
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 5, email: 'al@example.com' });
    const { controller } = buildVerifyController({
      verifyMagicToken,
      newJWTToken,
      persistToken,
      updateLastLoginAt,
      getUserById,
    });
    const req = {
      params: { token: 'valid-tok' },
      cookies: boundTo('valid-tok'),
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'jwt-login-tok',
      expect.objectContaining({
        maxAge: SESSION_MAX_AGE_MS,
        httpOnly: true,
        sameSite: 'lax',
      })
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({});
    expect(persistToken).toHaveBeenCalledWith('jwt-login-tok', '5');
    expect(updateLastLoginAt).toHaveBeenCalledWith('5');
  });

  it('returns purpose and reset_token for a password_reset token', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 8, purpose: 'password_reset' });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 8, email: 'reset@example.com' });
    const updateResetToken = vi.fn().mockResolvedValue(undefined);
    const userService = {
      ...magicTokenLookups(verifyMagicToken),
      getUserById,
      updateResetToken,
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
      markEmailVerified: vi.fn().mockResolvedValue(1),
    } as unknown as UsersService;
    const authService = {
      newJWTToken: vi.fn().mockResolvedValue('jwt-tok'),
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      params: { token: 'reset-tok' },
      cookies: boundTo('reset-tok'),
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const jsonCall = res.json.mock.calls[0][0];
    expect(jsonCall.purpose).toBe('password_reset');
    expect(typeof jsonCall.reset_token).toBe('string');
    expect(jsonCall.reset_token.length).toBeGreaterThan(0);
    expect(updateResetToken).toHaveBeenCalledWith('8', jsonCall.reset_token);
  });

  it('marks email verified after a successful login magic link', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 5, purpose: 'login' });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 5, email: 'al@example.com' });
    const markEmailVerified = vi.fn().mockResolvedValue(1);
    const { controller } = buildVerifyController({
      verifyMagicToken,
      getUserById,
      markEmailVerified,
    });
    const req = {
      params: { token: 'valid-tok' },
      cookies: boundTo('valid-tok'),
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(markEmailVerified).toHaveBeenCalledWith('5', 'magic_link');
  });

  it('re-establishes one clean session when an authenticated user clicks the link on the same device', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 5, purpose: 'login' });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 5, email: 'al@example.com' });
    const newJWTToken = vi.fn().mockResolvedValue('fresh-session-tok');
    const persistToken = vi.fn().mockResolvedValue(undefined);
    const updateLastLoginAt = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildVerifyController({
      verifyMagicToken,
      getUserById,
      newJWTToken,
      persistToken,
      updateLastLoginAt,
    });
    const req = {
      params: { token: 'valid-tok' },
      cookies: { ...boundTo('valid-tok'), token: 'stale-session-tok' },
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(persistToken).toHaveBeenCalledTimes(1);
    expect(persistToken).toHaveBeenCalledWith('fresh-session-tok', '5');
    expect(updateLastLoginAt).toHaveBeenCalledTimes(1);
    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'fresh-session-tok',
      expect.objectContaining({ sameSite: 'lax' })
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({});
    expect(next).not.toHaveBeenCalled();
  });

  it('marks email verified after a successful password_reset magic link', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 8, purpose: 'password_reset' });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 8, email: 'reset@example.com' });
    const markEmailVerified = vi.fn().mockResolvedValue(1);
    const updateResetToken = vi.fn().mockResolvedValue(undefined);
    const userService = {
      ...magicTokenLookups(verifyMagicToken),
      getUserById,
      updateResetToken,
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
      markEmailVerified,
    } as unknown as UsersService;
    const authService = {
      newJWTToken: vi.fn().mockResolvedValue('jwt-tok'),
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      params: { token: 'reset-tok' },
      cookies: boundTo('reset-tok'),
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(markEmailVerified).toHaveBeenCalledWith('8', 'magic_link_reset');
  });

  it('echoes a validated relative redirect for a login token', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 5, purpose: 'login' });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 5, email: 'al@example.com' });
    const { controller } = buildVerifyController({
      verifyMagicToken,
      getUserById,
      newJWTToken: vi.fn().mockResolvedValue('jwt-login-tok'),
    });
    const req = {
      params: { token: 'valid-tok' },
      cookies: boundTo('valid-tok'),
      query: { redirect: '/upload' },
    } as unknown as express.Request;
    const res = buildVerifyRes();
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(res.json).toHaveBeenCalledWith({ redirect: '/upload' });
  });

  it.each(['https://evil.example', '//evil.example', '/\\evil'])(
    'drops the unsafe redirect %s and returns an empty body',
    async (unsafe) => {
      const verifyMagicToken = vi
        .fn()
        .mockResolvedValue({ userId: 5, purpose: 'login' });
      const getUserById = vi
        .fn()
        .mockResolvedValue({ id: 5, email: 'al@example.com' });
      const { controller } = buildVerifyController({
        verifyMagicToken,
        getUserById,
        newJWTToken: vi.fn().mockResolvedValue('jwt-login-tok'),
      });
      const req = {
        params: { token: 'valid-tok' },
        cookies: boundTo('valid-tok'),
        query: { redirect: unsafe },
      } as unknown as express.Request;
      const res = buildVerifyRes();
      const next = vi.fn();

      await controller.verifyMagicLink(req, res, next);

      expect(res.json).toHaveBeenCalledWith({});
    }
  );
});

describe('UsersController.loginWithGoogle', () => {
  const buildGoogleController = (overrides?: {
    getUserFrom?: Mock;
    registerVerifiedIdentity?: Mock;
    markEmailVerified?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    loginWithGoogle?: Mock;
  }) => {
    const mockUser = { id: 7, email: 'g@example.com' };
    const userService = {
      getUserFrom:
        overrides?.getUserFrom ??
        vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
      registerVerifiedIdentity:
        overrides?.registerVerifiedIdentity ??
        vi.fn().mockResolvedValue([{ id: 7 }]),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      loginWithGoogle:
        overrides?.loginWithGoogle ??
        vi.fn().mockResolvedValue({
          ok: true,
          email: 'g@example.com',
          name: 'Google User',
        }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('google-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService, authService };
  };

  const buildGoogleRes = () => {
    const redirect = vi.fn();
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    const status = vi.fn().mockReturnThis();
    return {
      redirect,
      cookie,
      clearCookie,
      status,
    } as unknown as express.Response & {
      redirect: Mock;
      cookie: Mock;
      clearCookie: Mock;
      status: Mock;
    };
  };

  it('confirms the address before it creates the session', async () => {
    const order: string[] = [];
    const { controller } = buildGoogleController({
      getUserFrom: vi.fn().mockResolvedValue({ id: 7, email: 'g@example.com' }),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return 1;
      }),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
    });

    await controller.loginWithGoogle(
      {
        query: { code: 'gauth-code', state: 'google-state' },
        cookies: { google_login_state: 'google-state' },
        headers: {},
      } as unknown as express.Request,
      buildGoogleRes()
    );

    expect(order).toEqual(['confirmed', 'session']);
  });

  it("registers new Google users with signup_origin set to 'google'", async () => {
    const register = vi.fn().mockResolvedValue([{ id: 7 }]);
    const { controller } = buildGoogleController({
      registerVerifiedIdentity: register,
    });
    const req = {
      query: { code: 'gauth-code', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildGoogleRes();

    await controller.loginWithGoogle(req, res);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'g@example.com',
      'google',
      expect.objectContaining({ method: 'google' })
    );
  });

  it.each([
    ['granted', 'anon-google'],
    ['denied', null],
  ])(
    'hands a new Google account the anon id only when consent is %s',
    async (consent, expectedAnonymousId) => {
      const register = vi.fn().mockResolvedValue([{ id: 7 }]);
      const { controller } = buildGoogleController({
        registerVerifiedIdentity: register,
      });
      const req = {
        query: { code: 'gauth-code', state: 'google-state' },
        cookies: {
          google_login_state: 'google-state',
          anon_id: 'anon-google',
          cookie_consent: consent,
        },
        headers: {},
      } as unknown as express.Request;

      await controller.loginWithGoogle(req, buildGoogleRes());

      expect(register).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'g@example.com',
        'google',
        expect.objectContaining({
          method: 'google',
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  it('does not call register for an existing Google user', async () => {
    const existingUser = { id: 9, email: 'existing@example.com' };
    const getUserFrom = vi.fn().mockResolvedValue(existingUser);
    const register = vi.fn();
    const { controller } = buildGoogleController({
      getUserFrom,
      registerVerifiedIdentity: register,
    });
    const req = {
      query: { code: 'gauth-code', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildGoogleRes();

    await controller.loginWithGoogle(req, res);

    expect(register).not.toHaveBeenCalled();
  });

  it('records a Google sign-in onto an existing unverified account', async () => {
    trackMock.mockClear();
    const getUserFrom = vi.fn().mockResolvedValue({
      id: 9,
      email: 'existing@example.com',
      email_verified: false,
      created_at: new Date('2025-01-01T00:00:00.000Z'),
    });
    const { controller } = buildGoogleController({ getUserFrom });
    const req = {
      query: { code: 'gauth-code', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;

    await controller.loginWithGoogle(req, buildGoogleRes());

    expect(trackMock).toHaveBeenCalledWith('unverified_account_signin', {
      userId: 9,
      props: { surface: 'google', account_age: 'over_30d' },
    });
  });

  it('does not record a Google sign-in that creates the account', async () => {
    trackMock.mockClear();
    const { controller } = buildGoogleController();
    const req = {
      query: { code: 'gauth-code', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;

    await controller.loginWithGoogle(req, buildGoogleRes());

    expect(
      trackMock.mock.calls.filter(
        ([name]) => name === 'unverified_account_signin'
      )
    ).toHaveLength(0);
  });

  it('redirects with error=google_signin_failed when the token exchange fails', async () => {
    const loginWithGoogle = vi.fn().mockResolvedValue({
      ok: false,
      reason: 'token_exchange_failed',
      message: 'Error: invalid_grant',
    });
    const { controller } = buildGoogleController({ loginWithGoogle });
    const req = {
      query: { code: 'gauth-code', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildGoogleRes();

    await controller.loginWithGoogle(req, res);

    expect(res.redirect).toHaveBeenCalledWith(
      '/login?error=google_signin_failed'
    );
  });

  it('redirects with error=google_signin_failed when the OAuth code is missing', async () => {
    const { controller } = buildGoogleController();
    const req = {
      query: { state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildGoogleRes();

    await controller.loginWithGoogle(req, res);

    expect(res.redirect).toHaveBeenCalledWith(
      '/login?error=google_signin_failed'
    );
  });
});

vi.mock('../data_layer/OauthIdentitiesRepository');
vi.mock('../data_layer/NotionRespository');

describe('UsersController.loginWithMicrosoft', () => {
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    MockedOauthIdentitiesRepo.mockClear();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  const buildMicrosoftController = (overrides?: {
    getUserFrom?: Mock;
    getUserById?: Mock;
    registerVerifiedIdentity?: Mock;
    markEmailVerified?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    loginWithMicrosoft?: Mock;
  }) => {
    const mockUser = { id: 11, email: 'm@example.com' };
    const userService = {
      getUserFrom:
        overrides?.getUserFrom ??
        vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
      getUserById:
        overrides?.getUserById ?? vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity:
        overrides?.registerVerifiedIdentity ??
        vi.fn().mockResolvedValue([{ id: 11 }]),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      loginWithMicrosoft:
        overrides?.loginWithMicrosoft ??
        vi.fn().mockResolvedValue({
          subject: 'ms-sub-001',
          email: 'm@example.com',
          name: 'Microsoft User',
          emailVerified: true,
        }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('microsoft-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService, authService };
  };

  const buildMicrosoftRes = () => {
    const redirect = vi.fn();
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    const status = vi.fn().mockReturnThis();
    return {
      redirect,
      cookie,
      clearCookie,
      status,
    } as unknown as express.Response & {
      redirect: Mock;
      cookie: Mock;
      clearCookie: Mock;
      status: Mock;
    };
  };

  const buildReq = (code: string | null = 'mauth-code') =>
    ({
      query:
        code == null
          ? { state: 'microsoft-state' }
          : { code, state: 'microsoft-state' },
      cookies: { microsoft_login_state: 'microsoft-state' },
      headers: {},
    }) as unknown as express.Request;

  it('confirms the address before it creates the session', async () => {
    const order: string[] = [];
    const { controller } = buildMicrosoftController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 11, email: 'm@example.com' }),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return 1;
      }),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
    });

    await controller.loginWithMicrosoft(buildReq(), buildMicrosoftRes());

    expect(order).toEqual(['confirmed', 'session']);
  });

  it.each([
    ['granted', 'anon-microsoft'],
    ['denied', null],
  ])(
    'hands a new Microsoft account the anon id only when consent is %s',
    async (consent, expectedAnonymousId) => {
      const register = vi.fn().mockResolvedValue([{ id: 11 }]);
      const { controller } = buildMicrosoftController({
        registerVerifiedIdentity: register,
      });
      const req = buildReq();
      Object.assign(req.cookies, {
        anon_id: 'anon-microsoft',
        cookie_consent: consent,
      });

      await controller.loginWithMicrosoft(req, buildMicrosoftRes());

      expect(register).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'm@example.com',
        'microsoft',
        expect.objectContaining({
          method: 'microsoft',
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  it("creates a new user, links the identity, and stamps signup_origin='microsoft' when the verified email has no existing account", async () => {
    const register = vi.fn().mockResolvedValue([{ id: 11 }]);
    const { controller } = buildMicrosoftController({
      registerVerifiedIdentity: register,
    });

    await controller.loginWithMicrosoft(buildReq(), buildMicrosoftRes());

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'm@example.com',
      'microsoft',
      expect.objectContaining({ method: 'microsoft' })
    );
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'microsoft',
      'ms-sub-001',
      11
    );
  });

  it('signs in via subject lookup without calling register or re-linking when the identity already exists', async () => {
    const register = vi.fn();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue({
        user_id: 42,
        provider: 'microsoft',
        subject: 'ms-sub-001',
      });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 42, email: 'returner@outlook.com' });

    const { controller } = buildMicrosoftController({
      registerVerifiedIdentity: register,
      getUserById,
    });

    await controller.loginWithMicrosoft(buildReq(), buildMicrosoftRes());

    expect(getUserById).toHaveBeenCalledWith('42');
    expect(register).not.toHaveBeenCalled();
    expect(MockedOauthIdentitiesRepo.prototype.link).not.toHaveBeenCalled();
  });

  it('links the identity to the existing user when verified email matches but no identity row exists yet', async () => {
    const existingUser = { id: 13, email: 'existing@outlook.com' };
    const getUserFrom = vi.fn().mockResolvedValue(existingUser);
    const register = vi.fn();

    const { controller } = buildMicrosoftController({
      getUserFrom,
      registerVerifiedIdentity: register,
    });

    await controller.loginWithMicrosoft(buildReq(), buildMicrosoftRes());

    expect(register).not.toHaveBeenCalled();
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'microsoft',
      'ms-sub-001',
      13
    );
  });

  const microsoftRedirectCases: Array<
    [
      string,
      () => Parameters<typeof buildMicrosoftController>[0],
      string | null,
      (register: Mock) => void,
    ]
  > = [
    [
      'the email is not verified',
      () => ({
        loginWithMicrosoft: vi.fn().mockResolvedValue({
          subject: 'ms-sub-002',
          email: 'unverified@example.com',
          name: 'Unverified',
          emailVerified: false,
        }),
      }),
      'mauth-code',
      (register) => {
        expect(register).not.toHaveBeenCalled();
        expect(MockedOauthIdentitiesRepo.prototype.link).not.toHaveBeenCalled();
      },
    ],
    [
      'the email claim is missing and no identity exists',
      () => ({
        loginWithMicrosoft: vi.fn().mockResolvedValue({
          subject: 'ms-sub-003',
          email: undefined,
          name: 'No Email',
          emailVerified: true,
        }),
      }),
      'mauth-code',
      (register) => {
        expect(register).not.toHaveBeenCalled();
      },
    ],
    ['the OAuth code is missing', () => undefined, null, () => {}],
    [
      'the token exchange fails',
      () => ({ loginWithMicrosoft: vi.fn().mockResolvedValue(undefined) }),
      'bad-code',
      () => {},
    ],
  ];

  it.each(microsoftRedirectCases)(
    'redirects to /login when %s',
    async (_label, makeOverrides, code, assertExtra) => {
      const register = vi.fn();
      const { controller } = buildMicrosoftController({
        ...makeOverrides(),
        registerVerifiedIdentity: register,
      });
      const res = buildMicrosoftRes();

      await controller.loginWithMicrosoft(buildReq(code), res);

      expect(res.redirect).toHaveBeenCalledWith(
        '/login?error=microsoft_signin_failed'
      );
      assertExtra(register);
    }
  );
});

describe('UsersController.loginWithApple', () => {
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    MockedOauthIdentitiesRepo.mockClear();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
    MockedOauthIdentitiesRepo.prototype.updateRefreshToken = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  const buildAppleController = (overrides?: {
    getUserFrom?: Mock;
    getUserById?: Mock;
    registerVerifiedIdentity?: Mock;
    markEmailVerified?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    loginWithApple?: Mock;
  }) => {
    const mockUser = { id: 20, email: 'apple@example.com' };
    const userService = {
      getUserFrom:
        overrides?.getUserFrom ??
        vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
      getUserById:
        overrides?.getUserById ?? vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity:
        overrides?.registerVerifiedIdentity ??
        vi.fn().mockResolvedValue([{ id: 20 }]),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      loginWithApple:
        overrides?.loginWithApple ??
        vi.fn().mockResolvedValue({
          ok: true,
          subject: 'apple-sub-001',
          email: 'apple@example.com',
          emailVerified: true,
        }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('apple-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService, authService };
  };

  const buildAppleRes = () => {
    const redirect = vi.fn();
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    const status = vi.fn().mockReturnThis();
    return {
      redirect,
      cookie,
      clearCookie,
      status,
    } as unknown as express.Response & {
      redirect: Mock;
      cookie: Mock;
      clearCookie: Mock;
      status: Mock;
    };
  };

  const buildReq = (opts?: {
    code?: string | null;
    state?: string;
    stateCookie?: string;
    userField?: string;
  }) => {
    const state = opts?.state ?? 'valid-state-token';
    const stateCookie = opts?.stateCookie ?? 'valid-state-token';
    const code =
      opts?.code === null ? undefined : (opts?.code ?? 'apple-auth-code');
    const body: Record<string, string | undefined> = { state, code };
    if (opts?.userField) {
      body.user = opts.userField;
    }
    return {
      body,
      cookies: stateCookie ? { apple_login_state: stateCookie } : {},
      headers: {},
      query: {},
    } as unknown as express.Request;
  };

  it('confirms the address before it creates the session', async () => {
    const order: string[] = [];
    const { controller } = buildAppleController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 13, email: 'a@example.com' }),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return 1;
      }),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(order).toEqual(['confirmed', 'session']);
  });

  it.each([
    ['granted', 'anon-apple-web'],
    ['denied', null],
  ])(
    'hands a new web Apple account the anon id only when consent is %s',
    async (consent, expectedAnonymousId) => {
      const register = vi.fn().mockResolvedValue([{ id: 20 }]);
      const { controller } = buildAppleController({
        registerVerifiedIdentity: register,
      });
      const req = buildReq();
      Object.assign(req.cookies, {
        anon_id: 'anon-apple-web',
        cookie_consent: consent,
      });

      await controller.loginWithApple(req, buildAppleRes());

      expect(register).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'apple@example.com',
        'apple',
        expect.objectContaining({
          method: 'apple',
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  it("creates a new user, links the identity, and stamps signup_origin='apple' when the email has no existing account", async () => {
    const register = vi.fn().mockResolvedValue([{ id: 20 }]);
    const { controller } = buildAppleController({
      registerVerifiedIdentity: register,
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'apple@example.com',
      'apple',
      expect.objectContaining({ method: 'apple' })
    );
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'apple',
      'apple-sub-001',
      20,
      undefined
    );
  });

  it('stores the Apple refresh token on the linked identity when present', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 20 }]);
    const loginWithApple = vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-sub-001',
      email: 'apple@example.com',
      emailVerified: true,
      refreshToken: 'apple-refresh-555',
    });
    const { controller } = buildAppleController({
      registerVerifiedIdentity: register,
      loginWithApple,
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'apple',
      'apple-sub-001',
      20,
      'apple-refresh-555'
    );
  });

  it('refreshes the stored token when the identity already exists', async () => {
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue({
        user_id: 20,
        provider: 'apple',
        subject: 'apple-sub-001',
      });
    MockedOauthIdentitiesRepo.prototype.updateRefreshToken = vi
      .fn()
      .mockResolvedValue(undefined);
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 20, email: 'apple@example.com' });
    const loginWithApple = vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-sub-001',
      email: 'apple@example.com',
      emailVerified: true,
      refreshToken: 'apple-refresh-rotated',
    });

    const { controller } = buildAppleController({
      getUserById,
      loginWithApple,
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(
      MockedOauthIdentitiesRepo.prototype.updateRefreshToken
    ).toHaveBeenCalledWith('apple', 'apple-sub-001', 'apple-refresh-rotated');
  });

  it('signs in via subject lookup without calling register when the identity already exists', async () => {
    const register = vi.fn();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue({
        user_id: 20,
        provider: 'apple',
        subject: 'apple-sub-001',
      });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 20, email: 'apple@example.com' });

    const { controller } = buildAppleController({
      registerVerifiedIdentity: register,
      getUserById,
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(getUserById).toHaveBeenCalledWith('20');
    expect(register).not.toHaveBeenCalled();
    expect(MockedOauthIdentitiesRepo.prototype.link).not.toHaveBeenCalled();
  });

  it('links the identity to the existing user when email matches but no identity row exists yet', async () => {
    const existingUser = { id: 21, email: 'existing@example.com' };
    const getUserFrom = vi.fn().mockResolvedValue(existingUser);
    const register = vi.fn();

    const { controller } = buildAppleController({
      getUserFrom,
      registerVerifiedIdentity: register,
    });

    await controller.loginWithApple(buildReq(), buildAppleRes());

    expect(register).not.toHaveBeenCalled();
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'apple',
      'apple-sub-001',
      21,
      undefined
    );
  });

  const appleRedirectCases: Array<
    [
      string,
      () => Parameters<typeof buildAppleController>[0],
      Parameters<typeof buildReq>[0],
    ]
  > = [
    ['the state cookie is missing', () => undefined, { stateCookie: '' }],
    [
      'the state parameter does not match the cookie',
      () => undefined,
      { state: 'tampered', stateCookie: 'valid-state-token' },
    ],
    ['the code is absent', () => undefined, { code: null }],
    [
      'the token exchange fails',
      () => ({
        loginWithApple: vi.fn().mockResolvedValue({
          ok: false,
          reason: 'token_exchange_failed',
          message: 'HTTP 400 invalid_grant',
        }),
      }),
      undefined,
    ],
    [
      'email is missing and no identity exists',
      () => ({
        loginWithApple: vi.fn().mockResolvedValue({
          ok: true,
          subject: 'apple-sub-noemail',
          email: undefined,
          emailVerified: true,
        }),
      }),
      undefined,
    ],
  ];

  it.each(appleRedirectCases)(
    'redirects to /login when %s',
    async (_label, makeOverrides, reqOpts) => {
      const { controller } = buildAppleController(makeOverrides());
      const res = buildAppleRes();

      await controller.loginWithApple(buildReq(reqOpts), res);

      expect(res.redirect).toHaveBeenCalledWith('/login');
    }
  );
});

describe('UsersController.deleteAccount — Apple token revocation', () => {
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;
  const SubscriptionServiceMock = SubscriptionService as unknown as {
    cancelUserSubscriptions: Mock;
    hasPlanOutOfReach: Mock;
  };

  beforeEach(() => {
    MockedOauthIdentitiesRepo.mockClear();
    SubscriptionServiceMock.cancelUserSubscriptions = vi
      .fn()
      .mockResolvedValue(undefined);
    SubscriptionServiceMock.hasPlanOutOfReach = vi
      .fn()
      .mockResolvedValue(false);
  });

  const buildDeleteController = (overrides?: {
    refreshToken?: string | null;
    revokeAppleToken?: Mock;
    deleteUser?: Mock;
  }) => {
    MockedOauthIdentitiesRepo.prototype.findRefreshTokenByUserAndProvider = vi
      .fn()
      .mockResolvedValue(overrides?.refreshToken ?? null);
    const deleteUser =
      overrides?.deleteUser ?? vi.fn().mockResolvedValue(undefined);
    const userService = {
      getUserById: vi
        .fn()
        .mockResolvedValue({ id: 42, email: 'apple@example.com' }),
      deleteUser,
    } as unknown as UsersService;
    const authService = {
      revokeAppleToken:
        overrides?.revokeAppleToken ?? vi.fn().mockResolvedValue(true),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, userService, authService, deleteUser };
  };

  const buildDeleteReq = () =>
    ({
      body: {},
      cookies: {},
      headers: {},
      query: {},
    }) as unknown as express.Request;

  const buildDeleteRes = () => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const clearCookie = vi.fn();
    return { json, status, clearCookie } as unknown as express.Response & {
      json: Mock;
      status: Mock;
      clearCookie: Mock;
    };
  };

  it('clears the session cookie once the account is deleted', async () => {
    const { controller } = buildDeleteController();
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.clearCookie).toHaveBeenCalledWith(
      'token',
      clearSessionCookieOptions()
    );
  });

  it('keeps the session cookie when the deletion is refused', async () => {
    SubscriptionServiceMock.hasPlanOutOfReach.mockResolvedValue(true);
    const { controller } = buildDeleteController();
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it('revokes the stored Apple refresh token before deleting the user', async () => {
    const revokeAppleToken = vi.fn().mockResolvedValue(true);
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildDeleteController({
      refreshToken: 'apple-refresh-del',
      revokeAppleToken,
      deleteUser,
    });
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(revokeAppleToken).toHaveBeenCalledWith('apple-refresh-del');
    const revokeOrder = revokeAppleToken.mock.invocationCallOrder[0];
    const deleteOrder = deleteUser.mock.invocationCallOrder[0];
    expect(revokeOrder).toBeLessThan(deleteOrder);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('completes deletion without revoking when no Apple identity token exists', async () => {
    const revokeAppleToken = vi.fn();
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildDeleteController({
      refreshToken: null,
      revokeAppleToken,
      deleteUser,
    });
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(revokeAppleToken).not.toHaveBeenCalled();
    expect(deleteUser).toHaveBeenCalledWith('42', expect.any(NotionRepository));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('still deletes the account when Apple revocation throws', async () => {
    const revokeAppleToken = vi
      .fn()
      .mockRejectedValue(new Error('apple revoke down'));
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildDeleteController({
      refreshToken: 'apple-refresh-del',
      revokeAppleToken,
      deleteUser,
    });
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(deleteUser).toHaveBeenCalledWith('42', expect.any(NotionRepository));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('refuses with 409 and cancels nothing over a plan the account has not proven', async () => {
    SubscriptionServiceMock.hasPlanOutOfReach.mockResolvedValue(true);
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildDeleteController({ deleteUser });
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(
      SubscriptionServiceMock.cancelUserSubscriptions
    ).not.toHaveBeenCalled();
  });

  it('aborts the deletion with 502 when the subscription cancel fails', async () => {
    SubscriptionServiceMock.cancelUserSubscriptions = vi
      .fn()
      .mockRejectedValue(new Error('stripe down'));
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const { controller } = buildDeleteController({ deleteUser });
    const res = buildDeleteRes();

    await controller.deleteAccount(
      buildDeleteReq(),
      Object.assign(res, {
        locals: { owner: '42' },
      }) as unknown as express.Response
    );

    expect(deleteUser).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(502);
  });

  it('keeps the Stripe subscription id out of the cancel failure log', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    SubscriptionServiceMock.cancelUserSubscriptions = vi.fn().mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: "No such subscription: 'sub_SecretTest123abc'",
        type: 'invalid_request_error',
        code: 'resource_missing',
        statusCode: 404,
      })
    );
    const { controller } = buildDeleteController();
    const res = buildDeleteRes();

    try {
      await controller.deleteAccount(
        buildDeleteReq(),
        Object.assign(res, {
          locals: { owner: '42' },
        }) as unknown as express.Response
      );

      const logged = errorSpy.mock.calls
        .map((args) => inspect(args, { depth: null }))
        .join('\n');
      expect(res.status).toHaveBeenCalledWith(502);
      expect(logged).toContain('resource_missing');
      expect(logged).not.toContain('sub_SecretTest123abc');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('UsersController.login — Notion-aware redirect', () => {
  const MockedNotionRepo = NotionRepository as MockedClass<
    typeof NotionRepository
  >;

  beforeEach(() => {
    MockedNotionRepo.mockClear();
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);
  });

  const buildLoginController = (overrides?: {
    comparePasswordYielding?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    confirmSessionPassword?: Mock;
    storedPassword?: string;
  }) => {
    const mockUser = {
      id: 5,
      email: 'u@example.com',
      password: overrides?.storedPassword ?? '$2b$12$stored',
    };
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      isValidLogin: vi.fn().mockReturnValue(true),
      comparePasswordYielding:
        overrides?.comparePasswordYielding ?? vi.fn().mockResolvedValue(true),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('login-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
      confirmSessionPassword:
        overrides?.confirmSessionPassword ??
        vi.fn().mockResolvedValue({ kept: true }),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller };
  };

  const buildLoginRes = () => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const cookie = vi.fn();
    return { json, status, cookie } as unknown as express.Response & {
      json: Mock;
      status: Mock;
      cookie: Mock;
    };
  };

  it('redirects to /upload when user has no Notion token and no redirect param', async () => {
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: {},
    } as unknown as express.Request;
    const res = buildLoginRes();
    const next = vi.fn();

    await controller.login(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const payload = res.json.mock.calls[0][0];
    expect(payload.redirect).toBe('/upload');
  });

  it('redirects to /notion when user has a Notion token and no redirect param', async () => {
    MockedNotionRepo.prototype.getNotionData = vi
      .fn()
      .mockResolvedValue({ token: 'stored-tok', owner: 5 });
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: {},
    } as unknown as express.Request;
    const res = buildLoginRes();
    const next = vi.fn();

    await controller.login(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const payload = res.json.mock.calls[0][0];
    expect(payload.redirect).toBe('/notion');
  });

  it('respects explicit ?redirect= param even for Notion users', async () => {
    MockedNotionRepo.prototype.getNotionData = vi
      .fn()
      .mockResolvedValue({ token: 'stored-tok', owner: 5 });
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: { redirect: '/downloads' },
    } as unknown as express.Request;
    const res = buildLoginRes();
    const next = vi.fn();

    await controller.login(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    const payload = res.json.mock.calls[0][0];
    expect(payload.redirect).toBe('/downloads');
  });

  it('returns a password sign-in to the claim page it came from', async () => {
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: { redirect: '/account/claim' },
    } as unknown as express.Request;
    const res = buildLoginRes();

    await controller.login(req, res, vi.fn());

    expect(res.json.mock.calls[0][0].redirect).toBe('/account/claim');
  });

  it('returns a password sign-in to the account page it came from', async () => {
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: { redirect: '/account' },
    } as unknown as express.Request;
    const res = buildLoginRes();

    await controller.login(req, res, vi.fn());

    expect(res.json.mock.calls[0][0].redirect).toBe('/account');
  });

  it('returns a connector visitor to the pricing view they signed in from', async () => {
    MockedNotionRepo.prototype.getNotionData = vi
      .fn()
      .mockResolvedValue({ token: 'stored-tok', owner: 5 });
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: { redirect: '/pricing?ref=mcp&interval=year' },
    } as unknown as express.Request;
    const res = buildLoginRes();

    await controller.login(req, res, vi.fn());

    const payload = res.json.mock.calls[0][0];
    expect(payload.redirect).toBe('/pricing?ref=mcp&interval=year&r=1');
  });

  const passwordLoginReq = () =>
    ({
      body: { email: 'u@example.com', password: SAMPLE_PW },
      query: {},
    }) as unknown as express.Request;

  it('returns the session token in the password login body for the native app', async () => {
    const { controller } = buildLoginController();
    const res = buildLoginRes();

    await controller.login(passwordLoginReq(), res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({ token: 'login-jwt' });
  });

  it('checks the password it compared against the stored one after it saves the session', async () => {
    const confirmSessionPassword = vi.fn().mockResolvedValue({ kept: true });
    const { controller } = buildLoginController({ confirmSessionPassword });

    await controller.login(passwordLoginReq(), buildLoginRes(), vi.fn());

    expect(confirmSessionPassword).toHaveBeenCalledWith(
      'login-jwt',
      '5',
      '$2b$12$stored'
    );
  });

  const EARLIER_HASH = '$2b$12$earlier';
  const matchesEarlierPassword = () =>
    vi.fn(
      async (plain: string, hash: string) =>
        plain === SAMPLE_PW &&
        (hash === EARLIER_HASH || hash === '$2b$12$stored')
    );

  it('refuses the login without a cookie when a confirmation retired the password while it ran', async () => {
    const { controller } = buildLoginController({
      comparePasswordYielding: matchesEarlierPassword(),
      confirmSessionPassword: vi.fn().mockResolvedValue({
        kept: false,
      }),
    });
    const res = buildLoginRes();

    await controller.login(passwordLoginReq(), res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Wrong email or password.',
    });
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('refuses the password that confirmation retired with the same body as any other', async () => {
    const { controller } = buildLoginController({
      comparePasswordYielding: matchesEarlierPassword(),
      storedPassword: retiredPassword(EARLIER_HASH),
    });
    const res = buildLoginRes();

    await controller.login(passwordLoginReq(), res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Wrong email or password.',
    });
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('answers any other password on an account with a retired one exactly as it answers an unknown address', async () => {
    const { controller } = buildLoginController({
      comparePasswordYielding: vi.fn().mockResolvedValue(false),
      storedPassword: retiredPassword(EARLIER_HASH),
    });
    const res = buildLoginRes();
    const unknownAddressController = new UsersController(
      {
        getUserFrom: vi.fn().mockResolvedValue(undefined),
        foldedLoginIdentifier: vi.fn().mockResolvedValue('nobody@example.com'),
      } as unknown as UsersService,
      {
        isValidLogin: vi.fn().mockReturnValue(true),
        comparePasswordYielding: vi.fn().mockResolvedValue(false),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const unknownAddressRes = buildLoginRes();

    await controller.login(passwordLoginReq(), res, vi.fn());
    await unknownAddressController.login(
      passwordLoginReq(),
      unknownAddressRes,
      vi.fn()
    );

    expect(res.status).toHaveBeenCalledWith(401);
    expect(unknownAddressRes.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0]).toEqual({
      message: 'Wrong email or password.',
    });
    expect(res.json.mock.calls[0][0]).toEqual(
      unknownAddressRes.json.mock.calls[0][0]
    );
  });

  it('gives no hint for a stored password that is not a bcrypt hash', async () => {
    const { controller } = buildLoginController({
      comparePasswordYielding: vi.fn().mockResolvedValue(false),
      storedPassword: 'legacy-google-password',
    });
    const res = buildLoginRes();

    await controller.login(passwordLoginReq(), res, vi.fn());

    expect(res.json).toHaveBeenCalledWith({
      message: 'Wrong email or password.',
    });
  });

  it('returns a visitor to the limit page they signed in from', async () => {
    const { controller } = buildLoginController();
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: { redirect: '/limit?kind=card_count' },
    } as unknown as express.Request;
    const res = buildLoginRes();

    await controller.login(req, res, vi.fn());

    const payload = res.json.mock.calls[0][0];
    expect(payload.redirect).toBe('/limit?kind=card_count');
  });
});

describe('UsersController.loginWithNotion — error recording', () => {
  const buildNotionController = (
    loginWithNotionResult: Record<string, unknown> | null,
    getUserFromResult: Record<string, unknown> | null = null
  ) => {
    const recordExecute = vi.fn().mockResolvedValue(undefined);
    const recordError = { execute: recordExecute };

    const authService = {
      loginWithNotion: vi.fn().mockResolvedValue(loginWithNotionResult),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken: vi.fn().mockResolvedValue(null),
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(getUserFromResult),
      registerVerifiedIdentity: vi.fn().mockResolvedValue(undefined),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>,
      recordError as unknown as import('../usecases/observability/RecordUserVisibleErrorUseCase').RecordUserVisibleErrorUseCase
    );
    return { controller, recordExecute };
  };

  const buildRedirectRes = () => {
    const redirect = vi.fn();
    const status = vi.fn().mockReturnValue({ send: vi.fn() });
    const clearCookie = vi.fn();
    return { redirect, status, clearCookie } as unknown as express.Response & {
      redirect: Mock;
      status: Mock;
      clearCookie: Mock;
    };
  };

  it('records oauth_cancelled when code query param is absent', async () => {
    const { controller, recordExecute } = buildNotionController(null);
    const req = {
      query: { state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithNotion(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_notion',
      code: 'oauth_cancelled',
    });
    expect(res.redirect).toHaveBeenCalledWith('/login?error=notion_cancelled');
  });

  it('records oauth_token_exchange_failed when loginWithNotion returns null', async () => {
    const { controller, recordExecute } = buildNotionController(null);
    const req = {
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithNotion(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_notion',
      code: 'oauth_token_exchange_failed',
    });
  });

  it('records oauth_user_creation_failed when user lookup returns null after register', async () => {
    const { controller, recordExecute } = buildNotionController(
      { email: 'n@notion.so', name: 'N', emailVerified: true, accessData: {} },
      null
    );
    const req = {
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithNotion(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_notion',
      code: 'oauth_user_creation_failed',
    });
  });
});

describe('UsersController.loginWithGoogle — error recording', () => {
  const buildOAuthController = (
    loginWithGoogleResult: Record<string, unknown> | null,
    getUserFromResult: Record<string, unknown> | null = null
  ) => {
    const recordExecute = vi.fn().mockResolvedValue(undefined);
    const recordError = { execute: recordExecute };

    const authService = {
      loginWithGoogle: vi.fn().mockResolvedValue(loginWithGoogleResult),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken: vi.fn().mockResolvedValue(null),
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(getUserFromResult),
      registerVerifiedIdentity: vi.fn().mockResolvedValue(undefined),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
      markEmailVerified: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>,
      recordError as unknown as import('../usecases/observability/RecordUserVisibleErrorUseCase').RecordUserVisibleErrorUseCase
    );
    return { controller, recordExecute };
  };

  const buildRedirectRes = () => {
    const redirect = vi.fn();
    const status = vi.fn().mockReturnValue({ send: vi.fn() });
    const clearCookie = vi.fn();
    return { redirect, status, clearCookie } as unknown as express.Response & {
      redirect: Mock;
      status: Mock;
      clearCookie: Mock;
    };
  };

  it('records oauth_cancelled when code query param is absent', async () => {
    const { controller, recordExecute } = buildOAuthController(null);
    const req = {
      query: { state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithGoogle(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_cancelled',
    });
    expect(res.redirect).toHaveBeenCalledWith(
      '/login?error=google_signin_failed'
    );
  });

  it('records the real failure reason when loginWithGoogle reports a verify failure', async () => {
    const { controller, recordExecute } = buildOAuthController({
      ok: false,
      reason: 'verify_failed',
      message: 'JsonWebTokenError: invalid signature',
    });
    const req = {
      query: { code: 'auth-code-123', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithGoogle(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_token_exchange_failed',
      context: {
        reason: 'verify_failed',
        message: 'JsonWebTokenError: invalid signature',
        userAgent: null,
      },
    });
    expect(res.redirect).toHaveBeenCalledWith(
      '/login?error=google_signin_failed'
    );
  });

  it('records oauth_user_creation_failed when user lookup returns null after register', async () => {
    const { controller, recordExecute } = buildOAuthController(
      { ok: true, email: 'x@google.com', name: 'X' },
      null
    );
    const req = {
      query: { code: 'auth-code-123', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithGoogle(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_user_creation_failed',
    });
  });

  it('records oauth_email_not_verified and refuses when the provider reports the email unverified', async () => {
    const { controller, recordExecute } = buildOAuthController({
      ok: false,
      reason: 'email_not_verified',
      message: 'Google reports the email as unverified',
    });
    const req = {
      query: { code: 'auth-code-123', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
    } as unknown as express.Request;
    const res = buildRedirectRes();

    await controller.loginWithGoogle(req, res);

    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_google',
      code: 'oauth_email_not_verified',
      context: {
        reason: 'email_not_verified',
        message: 'Google reports the email as unverified',
        userAgent: null,
      },
    });
    expect(res.redirect).toHaveBeenCalledWith(
      '/login?error=google_signin_failed'
    );
  });
});

describe('UsersController.loginWithNotion', () => {
  const buildNotionDb = () => {
    const chainable: Record<string, Mock> = {};
    const methods = [
      'insert',
      'where',
      'first',
      'whereNull',
      'update',
      'onConflict',
      'merge',
    ];
    for (const m of methods) {
      chainable[m] = vi.fn().mockReturnValue(Promise.resolve([1]));
    }
    for (const m of ['where', 'whereNull', 'onConflict']) {
      chainable[m] = vi.fn().mockReturnValue(chainable);
    }
    chainable['insert'] = vi.fn().mockReturnValue(chainable);
    chainable['merge'] = vi.fn().mockResolvedValue([1]);
    const mockDb = vi.fn().mockReturnValue(chainable);
    return mockDb as unknown as ReturnType<
      typeof import('../data_layer').getDatabase
    >;
  };

  const buildNotionController = (overrides?: {
    getUserFrom?: Mock;
    registerVerifiedIdentity?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    loginWithNotion?: Mock;
  }) => {
    const mockUser = { id: 11, email: 'n@example.com' };
    const userService = {
      getUserFrom:
        overrides?.getUserFrom ??
        vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
      registerVerifiedIdentity:
        overrides?.registerVerifiedIdentity ??
        vi.fn().mockResolvedValue([{ id: 11 }]),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
      markEmailVerified: vi.fn().mockResolvedValue(1),
    } as unknown as UsersService;
    const authService = {
      loginWithNotion:
        overrides?.loginWithNotion ??
        vi.fn().mockResolvedValue({
          email: 'n@example.com',
          name: 'Notion User',
          emailVerified: true,
          accessData: {},
        }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('notion-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const recordExecute = vi.fn().mockResolvedValue(undefined);
    const controller = new UsersController(
      userService,
      authService,
      buildNotionDb(),
      {
        execute: recordExecute,
      } as unknown as import('../usecases/observability/RecordUserVisibleErrorUseCase').RecordUserVisibleErrorUseCase
    );
    return { controller, userService, authService, recordExecute };
  };

  const buildNotionRes = () => {
    const redirect = vi.fn();
    const cookie = vi.fn();
    const clearCookie = vi.fn();
    const status = vi.fn().mockReturnThis();
    return {
      redirect,
      cookie,
      clearCookie,
      status,
    } as unknown as express.Response & {
      redirect: Mock;
      cookie: Mock;
      clearCookie: Mock;
      status: Mock;
    };
  };

  it("registers new Notion users with signup_origin set to 'notion_oauth'", async () => {
    const register = vi.fn().mockResolvedValue([{ id: 11 }]);
    const { controller } = buildNotionController({
      registerVerifiedIdentity: register,
    });
    const req = {
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildNotionRes();

    await controller.loginWithNotion(req, res);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'n@example.com',
      'notion_oauth',
      expect.objectContaining({ method: 'notion_oauth' })
    );
  });

  it.each([
    ['granted', 'anon-notion'],
    ['denied', null],
  ])(
    'hands a new Notion account the anon id only when consent is %s',
    async (consent, expectedAnonymousId) => {
      const register = vi.fn().mockResolvedValue([{ id: 11 }]);
      const { controller } = buildNotionController({
        registerVerifiedIdentity: register,
      });
      const req = {
        query: { code: 'notion-code', state: 'login:notion-state' },
        cookies: {
          notion_login_state: 'notion-state',
          anon_id: 'anon-notion',
          cookie_consent: consent,
        },
        headers: {},
      } as unknown as express.Request;

      await controller.loginWithNotion(req, buildNotionRes());

      expect(register).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'n@example.com',
        'notion_oauth',
        expect.objectContaining({
          method: 'notion_oauth',
          anonymousId: expectedAnonymousId,
        })
      );
    }
  );

  const notionSignInRequest = () =>
    ({
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
      headers: {},
    }) as unknown as express.Request;

  const notionLogin = (emailVerified: boolean) =>
    vi.fn().mockResolvedValue({
      email: 'n@example.com',
      name: 'Notion User',
      emailVerified,
      accessData: {},
    });

  it.each([
    ['an existing account', { id: 12, email: 'n@example.com' }],
    ['a new account', null],
  ])(
    'sends a Notion sign-in to %s to the email link when Notion has not verified the address',
    async (_label, existingUser) => {
      const { controller, userService, authService, recordExecute } =
        buildNotionController({
          getUserFrom: vi.fn().mockResolvedValue(existingUser),
          loginWithNotion: notionLogin(false),
        });
      const res = buildNotionRes();

      await controller.loginWithNotion(notionSignInRequest(), res);

      expect(res.redirect).toHaveBeenCalledWith(
        '/login?error=notion_email_unverified'
      );
      expect(res.cookie).not.toHaveBeenCalled();
      expect(authService.newJWTToken).not.toHaveBeenCalled();
      expect(userService.registerVerifiedIdentity).not.toHaveBeenCalled();
      expect(userService.markEmailVerified).not.toHaveBeenCalled();
      expect(recordExecute).toHaveBeenCalledWith({
        userId: null,
        surface: 'oauth_notion',
        code: 'oauth_email_not_verified',
      });
    }
  );

  it('confirms an existing account the Notion-verified address signs in to', async () => {
    const { controller, userService } = buildNotionController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 12, email: 'n@example.com' }),
      loginWithNotion: notionLogin(true),
    });

    await controller.loginWithNotion(notionSignInRequest(), buildNotionRes());

    expect(userService.markEmailVerified).toHaveBeenCalledWith('12', 'notion');
  });

  it('confirms a new account created from a Notion-verified address', async () => {
    const { controller, userService } = buildNotionController({
      loginWithNotion: notionLogin(true),
    });

    await controller.loginWithNotion(notionSignInRequest(), buildNotionRes());

    expect(userService.markEmailVerified).toHaveBeenCalledWith('11', 'notion');
  });

  it('confirms the address before minting the new session, so a proof that ends old sessions keeps this one', async () => {
    const order: string[] = [];
    const { controller, userService } = buildNotionController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 12, email: 'n@example.com' }),
      loginWithNotion: notionLogin(true),
      persistToken: vi.fn(async () => {
        order.push('persistToken');
      }),
    });
    (userService.markEmailVerified as Mock).mockImplementation(async () => {
      order.push('markEmailVerified');
      return 1;
    });

    await controller.loginWithNotion(notionSignInRequest(), buildNotionRes());

    expect(order).toEqual(['markEmailVerified', 'persistToken']);
  });

  it('does not call register for an existing Notion user', async () => {
    const existingUser = { id: 12, email: 'existing@example.com' };
    const getUserFrom = vi.fn().mockResolvedValue(existingUser);
    const register = vi.fn();
    const { controller } = buildNotionController({
      getUserFrom,
      registerVerifiedIdentity: register,
    });
    const req = {
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
      headers: {},
    } as unknown as express.Request;
    const res = buildNotionRes();

    await controller.loginWithNotion(req, res);

    expect(register).not.toHaveBeenCalled();
  });
});

describe('UsersController cookie options — 30-day persistent session', () => {
  const EXPECTED_COOKIE_OPTIONS = {
    maxAge: SESSION_MAX_AGE_MS,
    httpOnly: true,
    sameSite: 'lax',
  };

  it('sets maxAge, httpOnly, and sameSite on the token cookie during email/password login', async () => {
    const MockedNotionRepo = NotionRepository as MockedClass<
      typeof NotionRepository
    >;
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);
    const mockUser = { id: 5, email: 'u@example.com', pw: '$2b$10$hash' };
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      isValidLogin: vi.fn().mockReturnValue(true),
      comparePasswordYielding: vi.fn().mockResolvedValue(true),
      newJWTToken: vi.fn().mockResolvedValue('login-jwt'),
      persistToken: vi.fn().mockResolvedValue(undefined),
      confirmSessionPassword: vi.fn().mockResolvedValue({ kept: true }),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      body: { email: 'u@example.com', credentials: 'mock' },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.login(req, res, next);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'login-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during registration', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const newJWTToken = vi.fn().mockResolvedValue('register-jwt');
    const { controller } = buildController({ register, newJWTToken });
    const req = {
      body: { email: 'new@example.com', password: SAMPLE_PW },
      query: {},
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'register-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during magic link verification', async () => {
    const verifyMagicToken = vi
      .fn()
      .mockResolvedValue({ userId: 5, purpose: 'login' });
    const newJWTToken = vi.fn().mockResolvedValue('magic-jwt');
    const persistToken = vi.fn().mockResolvedValue(undefined);
    const updateLastLoginAt = vi.fn().mockResolvedValue(undefined);
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 5, email: 'al@example.com' });
    const markEmailVerified = vi.fn().mockResolvedValue(1);
    const userService = {
      ...magicTokenLookups(verifyMagicToken),
      getUserById,
      updateLastLoginAt,
      markEmailVerified,
    } as unknown as UsersService;
    const authService = {
      newJWTToken,
      persistToken,
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      params: { token: 'magic-tok' },
      cookies: boundTo('magic-tok'),
    } as unknown as express.Request;
    const res = {
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
    } as unknown as express.Response & { cookie: Mock };
    const next = vi.fn();

    await controller.verifyMagicLink(req, res, next);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'magic-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during Google OAuth login', async () => {
    const mockUser = { id: 7, email: 'g@example.com' };
    const MockedNotionRepo = NotionRepository as MockedClass<
      typeof NotionRepository
    >;
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity: vi.fn().mockResolvedValue([{ id: 7 }]),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const newJWTToken = vi.fn().mockResolvedValue('google-jwt');
    const authService = {
      loginWithGoogle: vi
        .fn()
        .mockResolvedValue({ ok: true, email: 'g@example.com', name: 'G' }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken,
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      query: { code: 'gauth', state: 'google-state' },
      cookies: { google_login_state: 'google-state' },
      headers: {},
    } as unknown as express.Request;
    const res = {
      redirect: vi.fn(),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as express.Response & { cookie: Mock };

    await controller.loginWithGoogle(req, res);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'google-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during Microsoft OAuth login', async () => {
    const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
      typeof OauthIdentitiesRepository
    >;
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
    const MockedNotionRepo = NotionRepository as MockedClass<
      typeof NotionRepository
    >;
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);

    const mockUser = { id: 11, email: 'm@example.com' };
    const newJWTToken = vi.fn().mockResolvedValue('microsoft-jwt');
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      getUserById: vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity: vi.fn().mockResolvedValue([{ id: 11 }]),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      loginWithMicrosoft: vi.fn().mockResolvedValue({
        subject: 'ms-sub',
        email: 'm@example.com',
        name: 'M',
        emailVerified: true,
      }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken,
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      query: { code: 'mauth', state: 'microsoft-state' },
      cookies: { microsoft_login_state: 'microsoft-state' },
      headers: {},
    } as unknown as express.Request;
    const res = {
      redirect: vi.fn(),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as express.Response & { cookie: Mock };

    await controller.loginWithMicrosoft(req, res);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'microsoft-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during Apple OAuth login', async () => {
    const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
      typeof OauthIdentitiesRepository
    >;
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
    const MockedNotionRepo = NotionRepository as MockedClass<
      typeof NotionRepository
    >;
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);

    const mockUser = { id: 20, email: 'apple@example.com' };
    const newJWTToken = vi.fn().mockResolvedValue('apple-jwt');
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      getUserById: vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity: vi.fn().mockResolvedValue([{ id: 20 }]),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      loginWithApple: vi.fn().mockResolvedValue({
        ok: true,
        subject: 'apple-sub',
        email: 'apple@example.com',
        emailVerified: true,
      }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken,
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = {
      body: { state: 'valid-state', code: 'apple-code' },
      cookies: { apple_login_state: 'valid-state' },
      headers: {},
      query: {},
    } as unknown as express.Request;
    const res = {
      redirect: vi.fn(),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as express.Response & { cookie: Mock };

    await controller.loginWithApple(req, res);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'apple-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });

  it('sets maxAge, httpOnly, and sameSite on the token cookie during Notion OAuth login', async () => {
    const chainable: Record<string, Mock> = {};
    const methods = [
      'insert',
      'where',
      'first',
      'whereNull',
      'update',
      'onConflict',
      'merge',
    ];
    for (const m of methods) {
      chainable[m] = vi.fn().mockReturnValue(Promise.resolve([1]));
    }
    for (const m of ['where', 'whereNull', 'onConflict']) {
      chainable[m] = vi.fn().mockReturnValue(chainable);
    }
    chainable['insert'] = vi.fn().mockReturnValue(chainable);
    chainable['merge'] = vi.fn().mockResolvedValue([1]);
    const mockDb = vi.fn().mockReturnValue(chainable) as unknown as ReturnType<
      typeof import('../data_layer').getDatabase
    >;

    const mockUser = { id: 11, email: 'n@example.com' };
    const newJWTToken = vi.fn().mockResolvedValue('notion-jwt');
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity: vi.fn().mockResolvedValue([{ id: 11 }]),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
      markEmailVerified: vi.fn().mockResolvedValue(1),
    } as unknown as UsersService;
    const authService = {
      loginWithNotion: vi.fn().mockResolvedValue({
        email: 'n@example.com',
        name: 'N',
        emailVerified: true,
        accessData: {},
      }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken,
      persistToken: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(userService, authService, mockDb);
    const req = {
      query: { code: 'notion-code', state: 'login:notion-state' },
      cookies: { notion_login_state: 'notion-state' },
      headers: {},
    } as unknown as express.Request;
    const res = {
      redirect: vi.fn(),
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      status: vi.fn().mockReturnThis(),
    } as unknown as express.Response & { cookie: Mock };

    await controller.loginWithNotion(req, res);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'notion-jwt',
      expect.objectContaining(EXPECTED_COOKIE_OPTIONS)
    );
  });
});

describe('UsersController.getCardUsage', () => {
  function controllerWithUsage(usage: Record<string, unknown>) {
    vi.mocked(UsersRepositoryClass).mockImplementationOnce(function () {
      return {
        getCardUsage: vi.fn().mockResolvedValue(usage),
      } as unknown as UsersRepositoryClass;
    });
    return new UsersController(
      {} as UsersService,
      {} as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
  }

  function usageResponse() {
    return {
      locals: { owner: 7 },
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };
  }

  it('shows a throwaway-email account the same monthly usage as any free account', async () => {
    const controller = controllerWithUsage({
      cards_used: 80,
      month_started_at: new Date(),
      disposable_email: true,
    });
    const res = usageResponse();

    await controller.getCardUsage({} as express.Request, res);

    expect(res.json).toHaveBeenCalledWith({
      cards_used: 80,
      cards_limit: 100,
      unlimited: false,
    });
  });

  it('shows an ordinary free account its monthly usage', async () => {
    const controller = controllerWithUsage({
      cards_used: 80,
      month_started_at: new Date(),
      disposable_email: false,
    });
    const res = usageResponse();

    await controller.getCardUsage({} as express.Request, res);

    expect(res.json).toHaveBeenCalledWith({
      cards_used: 80,
      cards_limit: 100,
      unlimited: false,
    });
  });

  it('shows a throwaway-email account that pays as unlimited', async () => {
    const controller = controllerWithUsage({
      cards_used: 0,
      month_started_at: new Date(),
      disposable_email: true,
    });
    const res = usageResponse();
    (res.locals as Record<string, unknown>).subscriber = true;

    await controller.getCardUsage({} as express.Request, res);

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ unlimited: true })
    );
  });
});

describe('UsersController.getLocals', () => {
  it('sends no feature booleans for the retired Day Pass card, AI preview and choice and wall Pro price flags', async () => {
    vi.mocked(getFeatureFlag).mockResolvedValue(false);
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(null),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: {} } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const { features } = res.json.mock.calls[0][0];
    expect(features).not.toHaveProperty('anonymousAiPreview');
    expect(features).not.toHaveProperty('anonymousAiChoice');
    expect(features).not.toHaveProperty('limitWallProPrice');
    expect(features).not.toHaveProperty('anonymousDayPassCard');
    const flagsRead = vi.mocked(getFeatureFlag).mock.calls.map(([key]) => key);
    expect(flagsRead).not.toContain('anonymous_day_pass_card');
    expect(flagsRead).not.toContain('anonymous_ai_preview');
    expect(flagsRead).not.toContain('anonymous_ai_choice');
    expect(flagsRead).not.toContain('limit_wall_pro_price');
  });

  it.each([true, false])(
    'turns on no pass-first wall outside the held-deck gate when the split test flag is %s',
    async (flagOn) => {
      vi.mocked(getFeatureFlag).mockImplementation(async (key: string) =>
        key === 'limit_wall_pass_first' ? flagOn : false
      );
      const userService = {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService;
      const authService = {
        getUserFrom: vi.fn().mockResolvedValue(null),
      } as unknown as AuthenticationService;
      const controller = new UsersController(
        userService,
        authService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      const req = {
        cookies: { anon_id: 'fresh-anon' },
      } as unknown as express.Request;
      const res = {
        locals: {},
        json: vi.fn(),
      } as unknown as express.Response & { json: Mock };

      await controller.getLocals(req, res);

      const { features } = res.json.mock.calls[0][0];
      expect(features).not.toHaveProperty('limitWallPassFirst');
      expect(getFeatureFlag).not.toHaveBeenCalledWith(
        'limit_wall_pass_first',
        false
      );
      vi.mocked(getFeatureFlag).mockReset().mockResolvedValue(false);
    }
  );

  it('includes email_verified in the user object', async () => {
    const mockUser = {
      id: 1,
      email: 'al@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 1,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.user.email_verified).toBe(true);
  });

  it('sends no hosted Anki request flag, which no client reads since Auto Sync left sale', async () => {
    const mockUser = {
      id: 1,
      email: 'al@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: new Date('2026-10-01T00:00:00.000Z'),
      owner: 1,
    };
    const controller = new UsersController(
      {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(mockUser),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(
      { cookies: { token: 'valid' } } as unknown as express.Request,
      res
    );

    expect(res.json.mock.calls[0][0]).not.toHaveProperty('hostedAnkiRequested');
  });

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])('sends disposable_email %s on the user as %s', async (stored, sent) => {
    const controller = new UsersController(
      {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue({
          id: 1,
          email: 'learner@yopmail.com',
          patreon: false,
          owner: 1,
          ...(stored == null ? {} : { disposable_email: stored }),
        }),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(
      { cookies: { token: 'valid' } } as unknown as express.Request,
      res
    );

    expect(res.json.mock.calls[0][0].user.disposable_email).toBe(sent);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a monthly plan', { subscriber: true }],
    ['an Auto Sync subscription', { subscriber: true, planSource: 'stripe' }],
    ['a pass', { subscriber: true, passKind: 'semester' }],
    ['lifetime access', { patreon: true }],
  ])(
    'sends disposable_email false to a throwaway-email account on %s',
    async (_label, payingLocals) => {
      const controller = new UsersController(
        {
          getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
        } as unknown as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue({
            id: 1,
            email: 'learner@yopmail.com',
            patreon: payingLocals.patreon === true,
            owner: 1,
            disposable_email: true,
          }),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      const res = {
        locals: { ...payingLocals },
        json: vi.fn(),
      } as unknown as express.Response & { json: Mock };

      await controller.getLocals(
        { cookies: { token: 'valid' } } as unknown as express.Request,
        res
      );

      expect(res.json.mock.calls[0][0].user.disposable_email).toBe(false);
    }
  );

  it('sends disposable_email false to a signed-out visitor', async () => {
    const controller = new UsersController(
      {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(null),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(
      { cookies: {} } as unknown as express.Request,
      res
    );

    expect(res.json.mock.calls[0][0].user.disposable_email).toBe(false);
  });

  it('sends no hosted Anki request flag to a signed-out visitor either', async () => {
    const controller = new UsersController(
      {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(null),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(
      { cookies: {} } as unknown as express.Request,
      res
    );

    const payload = res.json.mock.calls[0][0];
    expect(payload.user.id).toBeUndefined();
    expect(payload).not.toHaveProperty('hostedAnkiRequested');
  });

  it('marks autoSyncActive true for a patreon lifetime user with no Auto Sync subscription', async () => {
    (
      SubscriptionService.getUserActiveSubscriptions as Mock
    ).mockResolvedValueOnce([]);
    const mockUser = {
      id: 42,
      email: 'lifetime@example.com',
      email_verified: true,
      patreon: true,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 42,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.autoSyncActive).toBe(true);
  });

  it('counts no Auto Sync seats, since the plan is not on sale', async () => {
    vi.stubEnv('AUTO_SYNC_PRODUCT_ID', 'prod_auto_sync');
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue({
        id: 5,
        email: 'free@example.com',
        email_verified: true,
        patreon: false,
        owner: 5,
      }),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload).not.toHaveProperty('autoSyncCapReached');
    expect(payload.autoSyncActive).toBe(false);
    vi.unstubAllEnvs();
  });

  it('surfaces chat_consent_at on the user object so the consent modal closes after accept', async () => {
    const consentAt = new Date('2026-05-16T20:00:00.000Z');
    const mockUser = {
      id: 3,
      email: 'c@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      chat_consent_at: consentAt,
      owner: 3,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.user.chat_consent_at).toEqual(consentAt);
  });

  it('defaults chat_consent_at to null when the user has not consented', async () => {
    const mockUser = {
      id: 4,
      email: 'd@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      chat_consent_at: null,
      owner: 4,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.user.chat_consent_at).toBeNull();
  });

  it.each([
    [
      'anthropic for a consent recorded before providers were stored',
      new Date('2026-05-16T20:00:00.000Z'),
      null,
      'anthropic',
    ],
    [
      'the provider a consent was given for',
      new Date('2026-12-16T20:00:00.000Z'),
      'openai',
      'openai',
    ],
    ['null when the user has not consented', null, null, null],
  ])(
    'surfaces chat_consent_provider as %s',
    async (_label, consentAt, storedProvider, expected) => {
      const mockUser = {
        id: 5,
        email: 'e@example.com',
        email_verified: true,
        patreon: false,
        ankify_welcome_seen: false,
        hosted_anki_requested_at: null,
        chat_consent_at: consentAt,
        chat_consent_provider: storedProvider,
        owner: 5,
      };
      const userService = {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
      } as unknown as UsersService;
      const authService = {
        getUserFrom: vi.fn().mockResolvedValue(mockUser),
      } as unknown as AuthenticationService;
      const controller = new UsersController(
        userService,
        authService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      const req = { cookies: { token: 'valid' } } as unknown as express.Request;
      const res = {
        locals: {},
        json: vi.fn(),
      } as unknown as express.Response & { json: Mock };

      await controller.getLocals(req, res);

      const payload = res.json.mock.calls[0][0];
      expect(payload.user.chat_consent_provider).toBe(expected);
    }
  );

  it('maps a Day Pass holder to passKind 24h with a future expiry and null planSource', async () => {
    const mockUser = {
      id: 5,
      email: 'pass@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 5,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {
        subscriber: true,
        passKind: '24h',
        passExpiresAt: '2026-06-07T00:00:00.000Z',
        planSource: null,
      },
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.entitlement).toEqual({
      passKind: '24h',
      passExpiresAt: '2026-06-07T00:00:00.000Z',
      planSource: null,
    });
  });

  it('maps an unlimited subscriber to entitlement passKind unlimited with stripe planSource', async () => {
    const mockUser = {
      id: 6,
      email: 'sub@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 6,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {
        subscriber: true,
        planSource: 'stripe',
      },
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.entitlement).toEqual({
      passKind: 'unlimited',
      passExpiresAt: null,
      planSource: 'stripe',
    });
  });

  describe('claudeCardsByDefault', () => {
    const signedInUser = {
      id: 6,
      email: 'sub@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 6,
    };

    async function localsFor(
      locals: Record<string, unknown>,
      hasClaudeCardsByDefault: Mock,
      user: typeof signedInUser | null = signedInUser
    ) {
      const userService = {
        getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
        hasClaudeCardsByDefault,
      } as unknown as UsersService;
      const authService = {
        getUserFrom: vi.fn().mockResolvedValue(user),
      } as unknown as AuthenticationService;
      const controller = new UsersController(
        userService,
        authService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      const req = { cookies: { token: 'valid' } } as unknown as express.Request;
      const res = {
        locals,
        json: vi.fn(),
      } as unknown as express.Response & { json: Mock };
      await controller.getLocals(req, res);
      return res.json.mock.calls[0][0].claudeCardsByDefault;
    }

    it('says Claude cards are on by default for a paying account with no AI choice', async () => {
      const lookup = vi.fn().mockResolvedValue(true);

      expect(await localsFor({ subscriber: true }, lookup)).toBe(true);
      expect(lookup).toHaveBeenCalledWith(6, true);
    });

    it('is false for a free account without reading its history', async () => {
      const lookup = vi.fn().mockResolvedValue(true);

      expect(await localsFor({}, lookup)).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    });

    it('is false for a signed-out visitor', async () => {
      const lookup = vi.fn().mockResolvedValue(true);

      expect(await localsFor({ subscriber: true }, lookup, null)).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    });

    it('is false when the lookup fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const lookup = vi.fn().mockRejectedValue(new Error('db down'));

      expect(await localsFor({ subscriber: true }, lookup)).toBe(false);
      error.mockRestore();
    });
  });

  it('maps a Week Pass holder to entitlement passKind 7d', async () => {
    const mockUser = {
      id: 7,
      email: 'week@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 7,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {
        subscriber: true,
        passKind: '7d',
        passExpiresAt: '2026-06-12T00:00:00.000Z',
        planSource: null,
      },
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.entitlement).toEqual({
      passKind: '7d',
      passExpiresAt: '2026-06-12T00:00:00.000Z',
      planSource: null,
    });
  });

  it('returns an all-null entitlement for a free user', async () => {
    const mockUser = {
      id: 8,
      email: 'free@example.com',
      email_verified: true,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 8,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.entitlement).toEqual({
      passKind: null,
      passExpiresAt: null,
      planSource: null,
    });
  });

  it('defaults email_verified to false when user has no value', async () => {
    const mockUser = {
      id: 2,
      email: 'b@example.com',
      email_verified: undefined,
      patreon: false,
      ankify_welcome_seen: false,
      hosted_anki_requested_at: null,
      owner: 2,
    };
    const userService = {
      getSubscriptionLinkedEmail: vi.fn().mockResolvedValue(null),
    } as unknown as UsersService;
    const authService = {
      getUserFrom: vi.fn().mockResolvedValue(mockUser),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const req = { cookies: { token: 'valid' } } as unknown as express.Request;
    const res = {
      locals: {},
      json: vi.fn(),
    } as unknown as express.Response & { json: Mock };

    await controller.getLocals(req, res);

    const payload = res.json.mock.calls[0][0];
    expect(payload.user.email_verified).toBe(false);
  });
});

describe('UsersController.loginWithAppleNative', () => {
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    MockedOauthIdentitiesRepo.mockClear();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  const buildNativeController = (overrides?: {
    getUserFrom?: Mock;
    getUserById?: Mock;
    registerVerifiedIdentity?: Mock;
    markEmailVerified?: Mock;
    newJWTToken?: Mock;
    persistToken?: Mock;
    updateLastLoginAt?: Mock;
    verifyAppleIdentityToken?: Mock;
  }) => {
    const recordExecute = vi.fn().mockResolvedValue(undefined);
    const mockUser = { id: 30, email: 'native-apple@example.com' };
    const userService = {
      getUserFrom:
        overrides?.getUserFrom ??
        vi.fn().mockResolvedValueOnce(null).mockResolvedValue(mockUser),
      getUserById:
        overrides?.getUserById ?? vi.fn().mockResolvedValue(mockUser),
      registerVerifiedIdentity:
        overrides?.registerVerifiedIdentity ??
        vi.fn().mockResolvedValue([{ id: 30 }]),
      markEmailVerified:
        overrides?.markEmailVerified ?? vi.fn().mockResolvedValue(1),
      updateLastLoginAt:
        overrides?.updateLastLoginAt ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      verifyAppleIdentityToken:
        overrides?.verifyAppleIdentityToken ??
        vi.fn().mockResolvedValue({
          ok: true,
          subject: 'native-sub-001',
          email: 'native-apple@example.com',
        }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      newJWTToken:
        overrides?.newJWTToken ?? vi.fn().mockResolvedValue('native-apple-jwt'),
      persistToken:
        overrides?.persistToken ?? vi.fn().mockResolvedValue(undefined),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>,
      {
        execute: recordExecute,
      } as unknown as import('../usecases/observability/RecordUserVisibleErrorUseCase').RecordUserVisibleErrorUseCase
    );
    return { controller, userService, authService, recordExecute };
  };

  const buildNativeRes = () => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const cookie = vi.fn();
    return { json, status, cookie } as unknown as express.Response & {
      json: Mock;
      status: Mock;
      cookie: Mock;
    };
  };

  const buildReq = (
    body: Record<string, unknown> = {},
    cookies: Record<string, string> = {}
  ) =>
    ({
      body: { identityToken: 'apple-id-token', ...body },
      headers: {},
      cookies,
    }) as unknown as express.Request;

  it('confirms the address before it creates the session', async () => {
    const order: string[] = [];
    const { controller } = buildNativeController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 30, email: 'native-apple@example.com' }),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return true;
      }),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
    });

    await controller.loginWithAppleNative(buildReq(), buildNativeRes());

    expect(order).toEqual(['confirmed', 'session']);
  });

  it('marks the session it mints as an app session, whatever the request headers say', async () => {
    const newJWTToken = vi.fn().mockResolvedValue('native-apple-jwt');
    const { controller } = buildNativeController({
      getUserFrom: vi
        .fn()
        .mockResolvedValue({ id: 30, email: 'native-apple@example.com' }),
      newJWTToken,
    });
    const req = {
      body: { identityToken: 'apple-id-token' },
      headers: {
        'user-agent': 'Mozilla/5.0 Safari/605.1.15',
        'sec-fetch-mode': 'cors',
      },
      cookies: {},
    } as unknown as express.Request;

    await controller.loginWithAppleNative(req, buildNativeRes());

    expect(newJWTToken).toHaveBeenCalledWith(30, 'app');
  });

  it('returns 400 when identityToken is missing from the request body', async () => {
    const { controller } = buildNativeController();
    const req = { body: {}, headers: {} } as unknown as express.Request;
    const res = buildNativeRes();

    await controller.loginWithAppleNative(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'missing_identity_token' });
  });

  it('returns 401 and records the error when the identity token fails verification', async () => {
    const verifyAppleIdentityToken = vi
      .fn()
      .mockResolvedValue({ ok: false, reason: 'invalid_identity_token' });
    const { controller, recordExecute } = buildNativeController({
      verifyAppleIdentityToken,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid_identity_token' });
    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_apple_native',
      code: 'invalid_identity_token',
    });
  });

  it('sets a JWT cookie and returns 200 { ok: true } on successful sign-in', async () => {
    const { controller } = buildNativeController();
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(res.cookie).toHaveBeenCalledWith(
      'token',
      'native-apple-jwt',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' })
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });

  it('creates a new user and links the Apple identity when no account exists', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 30 }]);
    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'native-apple@example.com',
      'apple',
      expect.objectContaining({ method: 'apple' })
    );
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'apple',
      'native-sub-001',
      30,
      undefined
    );
  });

  // The native app sends its anon_id cookie on this request (#5094), so the
  // account_created row for a new account carries the device's anonymous id
  // and its earlier anonymous events join to the account, the same way the
  // web sign-up paths do.
  it.each([
    ['outside the EEA', '8.8.8.8', 'native-anon-1'],
    [
      'inside the EEA, where the app has no consent to send',
      '193.99.144.80',
      null,
    ],
  ])(
    'forwards the anon_id cookie to account creation for a new account %s only when tracking is allowed',
    async (_label, ip, expectedAnonymousId) => {
      const register = vi.fn().mockResolvedValue([{ id: 30 }]);
      const { controller } = buildNativeController({
        registerVerifiedIdentity: register,
      });
      const res = buildNativeRes();
      const req = buildReq({}, { anon_id: 'native-anon-1' });
      Object.assign(req, { ip });

      await controller.loginWithAppleNative(req, res);

      expect(register).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        'native-apple@example.com',
        'apple',
        expect.objectContaining({
          method: 'apple',
          anonymousId: expectedAnonymousId,
        })
      );
      expect(res.status).toHaveBeenCalledWith(200);
    }
  );

  it('creates the account with a null anonymous id when no anon_id cookie is sent', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 30 }]);
    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(register).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'native-apple@example.com',
      'apple',
      expect.objectContaining({ method: 'apple', anonymousId: null })
    );
  });

  // A web account's first Apple sign-in from the app links by email. No
  // account is created, so no account_created row carries anon_id; the app's
  // native_signin_completed event is what links that device.
  it('links an existing account by email without creating one, even with an anon_id cookie', async () => {
    const register = vi.fn();
    const existing = { id: 41, email: 'native-apple@example.com' };
    const getUserFrom = vi.fn().mockResolvedValue(existing);
    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
      getUserFrom,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(
      buildReq({}, { anon_id: 'native-anon-1' }),
      res
    );

    expect(register).not.toHaveBeenCalled();
    expect(MockedOauthIdentitiesRepo.prototype.link).toHaveBeenCalledWith(
      'apple',
      'native-sub-001',
      41,
      undefined
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });

  it('signs in via subject lookup without re-registering when the identity already exists', async () => {
    const register = vi.fn();
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue({
        user_id: 30,
        provider: 'apple',
        subject: 'native-sub-001',
      });
    const getUserById = vi
      .fn()
      .mockResolvedValue({ id: 30, email: 'native-apple@example.com' });

    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
      getUserById,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(register).not.toHaveBeenCalled();
    expect(getUserById).toHaveBeenCalledWith('30');
    expect(MockedOauthIdentitiesRepo.prototype.link).not.toHaveBeenCalled();
  });

  it('returns 401 when email is absent and no existing identity row exists', async () => {
    const verifyAppleIdentityToken = vi.fn().mockResolvedValue({
      ok: true,
      subject: 'native-sub-noemail',
      email: undefined,
    });
    const { controller } = buildNativeController({ verifyAppleIdentityToken });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      error: 'email_required_for_new_account',
    });
  });

  it('uses fullName from request body when creating a new account', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 30 }]);
    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(
      buildReq({ fullName: { givenName: 'Jane', familyName: 'Doe' } }),
      res
    );

    expect(register).toHaveBeenCalledWith(
      'Jane Doe',
      expect.any(String),
      'native-apple@example.com',
      'apple',
      expect.objectContaining({ method: 'apple' })
    );
  });

  it('falls back to email as name when fullName is absent', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 30 }]);
    const { controller } = buildNativeController({
      registerVerifiedIdentity: register,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(register).toHaveBeenCalledWith(
      'native-apple@example.com',
      expect.any(String),
      'native-apple@example.com',
      'apple',
      expect.objectContaining({ method: 'apple' })
    );
  });

  it('rejects and records oauth_email_not_verified when Apple reports the email unverified', async () => {
    const verifyAppleIdentityToken = vi
      .fn()
      .mockResolvedValue({ ok: false, reason: 'email_not_verified' });
    const { controller, recordExecute } = buildNativeController({
      verifyAppleIdentityToken,
    });
    const res = buildNativeRes();

    await controller.loginWithAppleNative(buildReq(), res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'email_not_verified' });
    expect(recordExecute).toHaveBeenCalledWith({
      userId: null,
      surface: 'oauth_apple_native',
      code: 'oauth_email_not_verified',
    });
  });
});

describe('UsersController.logOutEverywhere', () => {
  const buildLogOutEverywhereController = (logOutEverywhere: Mock) => {
    const authService = {
      logOutEverywhere,
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      {} as UsersService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller };
  };

  const buildResWithLocals = (owner: number | null) => {
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });
    const clearCookie = vi.fn();
    return {
      json,
      status,
      clearCookie,
      locals: { owner },
    } as unknown as express.Response & {
      json: Mock;
      status: Mock;
      clearCookie: Mock;
    };
  };

  it('revokes every session for the session owner and clears the cookie', async () => {
    const logOutEverywhere = vi.fn().mockResolvedValue(3);
    const { controller } = buildLogOutEverywhereController(logOutEverywhere);
    const req = {
      body: { owner: 999 },
    } as unknown as express.Request;
    const res = buildResWithLocals(7);
    const next = vi.fn();

    await controller.logOutEverywhere(req, res, next);

    expect(logOutEverywhere).toHaveBeenCalledWith(7);
    expect(logOutEverywhere).not.toHaveBeenCalledWith(999);
    expect(res.clearCookie).toHaveBeenCalledWith(
      'token',
      clearSessionCookieOptions()
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects when there is no session owner and never revokes', async () => {
    const logOutEverywhere = vi.fn();
    const { controller } = buildLogOutEverywhereController(logOutEverywhere);
    const req = {} as express.Request;
    const res = buildResWithLocals(null);
    const next = vi.fn();

    await controller.logOutEverywhere(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(logOutEverywhere).not.toHaveBeenCalled();
  });
});

describe('UsersController.newPassword', () => {
  const buildNewPasswordController = (
    overrides: {
      getUserByLiveResetToken?: Mock;
      resetPasswordEndingAccess?: Mock;
      markEmailVerified?: Mock;
    } = {}
  ) => {
    const getUserByLiveResetToken =
      overrides.getUserByLiveResetToken ?? vi.fn().mockResolvedValue({ id: 7 });
    const resetPasswordEndingAccess =
      overrides.resetPasswordEndingAccess ?? vi.fn().mockResolvedValue(1);
    const markEmailVerified =
      overrides.markEmailVerified ?? vi.fn().mockResolvedValue(undefined);
    const userService = {
      getUserByLiveResetToken,
      resetPasswordEndingAccess,
      markEmailVerified,
    } as unknown as UsersService;
    const authService = {
      isNewPasswordValid: vi.fn().mockReturnValue(false),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    return { controller, resetPasswordEndingAccess, markEmailVerified };
  };

  const buildReq = () =>
    ({
      body: { reset_token: 'a-token', password: 'longenoughpw' },
      headers: {},
      ip: '203.0.113.9',
    }) as unknown as express.Request;

  const buildRes = () =>
    ({
      status: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
    }) as unknown as express.Response;

  it('hands the hashed password and the reset token to the service', async () => {
    const { controller, resetPasswordEndingAccess } =
      buildNewPasswordController();
    const res = buildRes();

    await controller.newPassword(buildReq(), res, vi.fn());

    expect(resetPasswordEndingAccess).toHaveBeenCalledWith('hashed', 'a-token');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('marks the email verified once the emailed reset link is redeemed', async () => {
    const { controller, markEmailVerified } = buildNewPasswordController();
    const res = buildRes();

    await controller.newPassword(buildReq(), res, vi.fn());

    expect(markEmailVerified).toHaveBeenCalledWith('7', 'password_reset');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('still reports success when marking the email verified fails', async () => {
    const { controller } = buildNewPasswordController({
      markEmailVerified: vi.fn().mockRejectedValue(new Error('db down')),
    });
    const res = buildRes();
    const next = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await controller.newPassword(buildReq(), res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
  });

  it('does not mark the email verified when the token no longer redeems', async () => {
    const { controller, markEmailVerified } = buildNewPasswordController({
      getUserByLiveResetToken: vi.fn().mockResolvedValue(null),
      resetPasswordEndingAccess: vi.fn().mockResolvedValue(0),
    });

    await controller.newPassword(buildReq(), buildRes(), vi.fn());

    expect(markEmailVerified).not.toHaveBeenCalled();
  });

  it('answers invalid when the token no longer redeems', async () => {
    const { controller } = buildNewPasswordController({
      getUserByLiveResetToken: vi.fn().mockResolvedValue(null),
      resetPasswordEndingAccess: vi.fn().mockResolvedValue(0),
    });
    const res = buildRes();

    await controller.newPassword(buildReq(), res, vi.fn());

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('answers invalid when the row is gone even if a redeem is reported', async () => {
    const { controller, markEmailVerified } = buildNewPasswordController({
      getUserByLiveResetToken: vi.fn().mockResolvedValue(null),
    });
    const res = buildRes();

    await controller.newPassword(buildReq(), res, vi.fn());

    expect(markEmailVerified).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('UsersController.getAiCredits', () => {
  it.each([
    ['a free account', { owner: 7 }, true],
    ['a subscriber', { owner: 7, subscriber: true }, false],
    ['a lifetime account', { owner: 7, patreon: true }, false],
  ])(
    'tells %s holding a 250-credit pack whether bought credits pay for its uploads',
    async (_who, locals, pays) => {
      const { controller } = buildController();
      const res = buildRes();
      (res as unknown as { locals: Record<string, unknown> }).locals = locals;

      await controller.getAiCredits({} as express.Request, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const json = res.status.mock.results[0].value.json as Mock;
      expect(json).toHaveBeenCalledWith(
        expect.objectContaining({
          credits: 250,
          boughtCreditsPayUploads: pays,
          boughtCredits: pays ? 'ready' : null,
        })
      );
    }
  );

  it('returns 401 without an authenticated owner', async () => {
    const { controller } = buildController();
    const res = buildRes();
    (res as unknown as { locals: Record<string, unknown> }).locals = {};
    await controller.getAiCredits({} as express.Request, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Authentication required',
    });
  });
});

describe('UsersController.register ad-click attribution', () => {
  it('passes the parsed ad_click cookie to the service as telemetry.attribution', async () => {
    const register = vi.fn().mockResolvedValue([{ id: 1 }]);
    const { controller } = buildController({ register });
    const req = {
      body: { email: 'jane.doe@example.com', password: SAMPLE_PW },
      query: {},
      cookies: {
        cookie_consent: 'granted',
        ad_click: encodeURIComponent(
          JSON.stringify({ gclid: 'Cj0abc', utm_source: 'google', fbclid: 'x' })
        ),
      },
    } as unknown as express.Request;
    const res = buildRes();
    const next = vi.fn();

    await controller.register(req, res, next);

    expect(register).toHaveBeenCalledWith(
      '',
      'hashed',
      'jane.doe@example.com',
      null,
      expect.objectContaining({
        method: 'password',
        attribution: { gclid: 'Cj0abc', utm_source: 'google' },
      })
    );
  });
});

describe('UsersController — sign-in returns a connector to the authorize screen', () => {
  const AUTHORIZE_URL =
    '/mcp/authorize?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=s1&code_challenge=abc&code_challenge_method=S256';
  const RETURN_COOKIE = 'mcp_login_return';

  const MockedNotionRepo = NotionRepository as MockedClass<
    typeof NotionRepository
  >;
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    MockedNotionRepo.prototype.getNotionData = vi
      .fn()
      .mockResolvedValue({ token: 'stored-tok', owner: 5 });
    MockedNotionRepo.prototype.saveNotionToken = vi
      .fn()
      .mockResolvedValue(undefined);
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
    MockedOauthIdentitiesRepo.prototype.updateRefreshToken = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  const existingUser = { id: 5, email: 'u@example.com' };

  const buildSigninController = () => {
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(existingUser),
      getUserById: vi.fn().mockResolvedValue(existingUser),
      ...magicTokenLookups(
        vi.fn().mockResolvedValue({ userId: 5, purpose: 'login' })
      ),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      isValidLogin: vi.fn().mockReturnValue(true),
      comparePasswordYielding: vi.fn().mockResolvedValue(true),
      newJWTToken: vi.fn().mockResolvedValue('session-jwt'),
      persistToken: vi.fn().mockResolvedValue(undefined),
      confirmSessionPassword: vi.fn().mockResolvedValue({ kept: true }),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      loginWithGoogle: vi
        .fn()
        .mockResolvedValue({ ok: true, email: 'u@example.com', name: 'U' }),
      loginWithApple: vi.fn().mockResolvedValue({
        ok: true,
        subject: 'apple-sub-001',
        email: 'u@example.com',
        emailVerified: true,
      }),
      loginWithNotion: vi.fn().mockResolvedValue({
        email: 'u@example.com',
        name: 'U',
        emailVerified: true,
        accessData: {},
      }),
      loginWithMicrosoft: vi.fn().mockResolvedValue({
        subject: 'ms-sub-001',
        email: 'u@example.com',
        name: 'U',
        emailVerified: true,
      }),
    } as unknown as AuthenticationService;
    return new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
  };

  const buildSigninRes = () => {
    const json = vi.fn();
    const res = {
      json,
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      redirect: vi.fn(),
    } as unknown as express.Response & {
      json: Mock;
      cookie: Mock;
      clearCookie: Mock;
      redirect: Mock;
      status: Mock;
    };
    res.status = vi.fn().mockReturnValue(res);
    return res;
  };

  const passwordLogin = async (req: Partial<express.Request>) => {
    const res = buildSigninRes();
    await buildSigninController().login(
      {
        body: { email: 'u@example.com', password: SAMPLE_PW },
        query: {},
        cookies: {},
        ...req,
      } as unknown as express.Request,
      res,
      vi.fn()
    );
    return res;
  };

  it('password login returns the full authorize URL named by ?redirect=', async () => {
    const res = await passwordLogin({ query: { redirect: AUTHORIZE_URL } });

    expect(res.json).toHaveBeenCalledWith({
      token: 'session-jwt',
      redirect: AUTHORIZE_URL,
    });
  });

  it('password login falls back to the return cookie and clears it', async () => {
    const res = await passwordLogin({
      cookies: { [RETURN_COOKIE]: AUTHORIZE_URL },
    });

    expect(res.json).toHaveBeenCalledWith({
      token: 'session-jwt',
      redirect: AUTHORIZE_URL,
    });
    expect(res.clearCookie).toHaveBeenCalledWith(
      RETURN_COOKIE,
      expect.objectContaining({ path: '/' })
    );
  });

  it('an explicit ?redirect= wins over the return cookie, which is still cleared', async () => {
    const res = await passwordLogin({
      query: { redirect: '/downloads' },
      cookies: { [RETURN_COOKIE]: AUTHORIZE_URL },
    });

    expect(res.json).toHaveBeenCalledWith({
      token: 'session-jwt',
      redirect: '/downloads',
    });
    expect(res.clearCookie).toHaveBeenCalledWith(
      RETURN_COOKIE,
      expect.anything()
    );
  });

  it('ignores a tampered return cookie and lands as usual', async () => {
    const res = await passwordLogin({
      cookies: { [RETURN_COOKIE]: '//evil.com/mcp/authorize' },
    });

    expect(res.json).toHaveBeenCalledWith({
      token: 'session-jwt',
      redirect: '/notion',
    });
    expect(res.clearCookie).toHaveBeenCalledWith(
      RETURN_COOKIE,
      expect.anything()
    );
  });

  it('Google sign-in returns to the authorize URL from the return cookie', async () => {
    const res = buildSigninRes();

    await buildSigninController().loginWithGoogle(
      {
        query: { code: 'gauth-code', state: 'google-state' },
        cookies: {
          google_login_state: 'google-state',
          [RETURN_COOKIE]: AUTHORIZE_URL,
        },
        headers: {},
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
    expect(res.clearCookie).toHaveBeenCalledWith(
      RETURN_COOKIE,
      expect.anything()
    );
  });

  it('Apple sign-in (cross-site form POST) returns to the authorize URL from the return cookie', async () => {
    const res = buildSigninRes();

    await buildSigninController().loginWithApple(
      {
        body: { state: 'apple-state', code: 'apple-code' },
        cookies: {
          apple_login_state: 'apple-state',
          [RETURN_COOKIE]: AUTHORIZE_URL,
        },
        headers: {},
        query: {},
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it('Notion sign-in returns to the authorize URL instead of /notion', async () => {
    const res = buildSigninRes();

    await buildSigninController().loginWithNotion(
      {
        query: { code: 'notion-code', state: 'login:notion-state' },
        cookies: {
          notion_login_state: 'notion-state',
          [RETURN_COOKIE]: AUTHORIZE_URL,
        },
        headers: {},
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
    expect(res.clearCookie).toHaveBeenCalledWith(
      RETURN_COOKIE,
      expect.anything()
    );
  });

  it('Notion sign-in still lands on /notion without a return cookie', async () => {
    const res = buildSigninRes();

    await buildSigninController().loginWithNotion(
      {
        query: { code: 'notion-code', state: 'login:notion-state' },
        cookies: { notion_login_state: 'notion-state' },
        headers: {},
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith('/notion');
    expect(res.clearCookie.mock.calls.map(([name]) => name)).toEqual([
      'notion_login_state',
    ]);
  });

  it('a magic link login returns the authorize URL from the return cookie', async () => {
    const res = buildSigninRes();

    await buildSigninController().verifyMagicLink(
      {
        params: { token: 'valid-tok' },
        query: {},
        cookies: { ...boundTo('valid-tok'), [RETURN_COOKIE]: AUTHORIZE_URL },
      } as unknown as express.Request,
      res,
      vi.fn()
    );

    expect(res.json).toHaveBeenCalledWith({ redirect: AUTHORIZE_URL });
  });

  it('GET /login with no redirect sends a signed-in user to /upload', async () => {
    const controller = new UsersController(
      {} as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(existingUser),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = buildSigninRes();

    await controller.checkUser(
      {
        query: {},
        body: {},
        cookies: { token: 'session-jwt' },
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith('/upload');
    expect(res.clearCookie).not.toHaveBeenCalled();
  });

  it.each([
    ['https://2anki.com', 'https://2anki.com'],
    ['https://notion.2anki.com', 'https://notion.2anki.com'],
    ['https://dev.notion2anki.alemayhu.com', '/upload'],
    ['https://staging.2anki.net', '/upload'],
    ['https://app.2anki.net', '/upload'],
    ['https://templates.2anki.net/', '/upload'],
  ])(
    'GET /login?redirect=%s for a signed-in user lands on %s',
    async (redirect, expected) => {
      const controller = new UsersController(
        {} as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue(existingUser),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      const res = buildSigninRes();

      await controller.checkUser(
        {
          query: { redirect },
          body: {},
          cookies: { token: 'session-jwt' },
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith(expected);
    }
  );

  const callbackRedirectCases: [string, string][] = [
    ['https://2anki.net', 'https://2anki.net'],
    ['https://2anki.com', 'https://2anki.com'],
    ['https://notion.2anki.com', 'https://notion.2anki.com'],
    ['https://dev.notion2anki.alemayhu.com', '/upload'],
    ['https://dev.2anki.net', '/upload'],
    ['https://notion.2anki.net', '/upload'],
    ['https://dev.notion.2anki.net', '/upload'],
    ['https://staging.2anki.net', '/upload'],
    ['https://app.2anki.net', '/upload'],
    ['https://templates.2anki.net/', '/upload'],
    ['https://unknown.example', '/upload'],
    ['/downloads', '/downloads'],
  ];

  const callbacksWithRedirect: [
    string,
    (
      res: ReturnType<typeof buildSigninRes>,
      redirect: string
    ) => Promise<unknown>,
  ][] = [
    [
      'Google',
      (res, redirect) =>
        buildSigninController().loginWithGoogle(
          {
            query: { code: 'gauth-code', state: 'google-state', redirect },
            cookies: { google_login_state: 'google-state' },
            headers: {},
          } as unknown as express.Request,
          res
        ),
    ],
    [
      'Microsoft',
      (res, redirect) =>
        buildSigninController().loginWithMicrosoft(
          {
            query: { code: 'mauth-code', state: 'microsoft-state', redirect },
            cookies: { microsoft_login_state: 'microsoft-state' },
            headers: {},
          } as unknown as express.Request,
          res
        ),
    ],
    [
      'Apple (cross-site form POST)',
      (res, redirect) =>
        buildSigninController().loginWithApple(
          {
            body: { state: 'apple-state', code: 'apple-code', redirect },
            cookies: { apple_login_state: 'apple-state' },
            headers: {},
            query: {},
          } as unknown as express.Request,
          res
        ),
    ],
  ];

  describe.each(callbacksWithRedirect)(
    '%s sign-in with an explicit redirect',
    (_provider, signIn) => {
      it.each(callbackRedirectCases)(
        'redirect=%s lands on %s',
        async (redirect, expected) => {
          const res = buildSigninRes();

          await signIn(res, redirect);

          expect(res.redirect).toHaveBeenCalledWith(expected);
        }
      );
    }
  );

  it('GET /login for a signed-in user sends a connector straight back to authorize', async () => {
    const controller = new UsersController(
      {} as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(existingUser),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = buildSigninRes();

    await controller.checkUser(
      {
        query: { redirect: AUTHORIZE_URL },
        body: {},
        cookies: { token: 'session-jwt' },
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it('GET /login for a signed-in user returns a connector visitor to the pricing view', async () => {
    const controller = new UsersController(
      {} as UsersService,
      {
        getUserFrom: vi.fn().mockResolvedValue(existingUser),
      } as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = buildSigninRes();

    await controller.checkUser(
      {
        query: { redirect: '/pricing?ref=mcp' },
        body: {},
        cookies: { token: 'session-jwt' },
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith('/pricing?ref=mcp&r=1');
  });

  it('a magic link login returns a connector visitor to the pricing view', async () => {
    const res = buildSigninRes();

    await buildSigninController().verifyMagicLink(
      {
        params: { token: 'valid-tok' },
        query: { redirect: '/pricing?ref=mcp' },
        cookies: boundTo('valid-tok'),
      } as unknown as express.Request,
      res,
      vi.fn()
    );

    expect(res.json).toHaveBeenCalledWith({ redirect: '/pricing?ref=mcp' });
  });

  describe('a provider sign-in returns to the page that sent the visitor to /login', () => {
    const LOGIN_RETURN = 'login_return';
    const PRICING = '/pricing?ref=mcp';
    const PRICING_RETURN = '/pricing?ref=mcp&r=1';

    const signedOutLoginPage = async (
      redirect?: string,
      cookies: Record<string, string> = {}
    ) => {
      const res = buildSigninRes();
      const controller = new UsersController(
        {} as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue(null),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );
      Object.assign(res, { set: vi.fn(), send: vi.fn() });
      await controller.checkUser(
        {
          query: { redirect },
          body: {},
          cookies,
          headers: {},
        } as unknown as express.Request,
        res
      );
      return res;
    };

    const loginReturnCookies = (res: { cookie: Mock }) =>
      res.cookie.mock.calls.filter(([name]) => name === LOGIN_RETURN);

    it('GET /login serves the page to a signed-out visitor', async () => {
      const res = await signedOutLoginPage(undefined);

      expect(res.send).toHaveBeenCalledTimes(1);
      expect(res.redirect).not.toHaveBeenCalled();
    });

    it('GET /login with no session cookie leaves cookies alone', async () => {
      const res = await signedOutLoginPage(undefined);

      expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('GET /login clears a session cookie that no longer signs anyone in', async () => {
      const res = await signedOutLoginPage(undefined, {
        token: 'expired-jwt',
      });

      expect(res.clearCookie).toHaveBeenCalledWith(
        'token',
        clearSessionCookieOptions()
      );
      expect(res.send).toHaveBeenCalledTimes(1);
    });

    it('GET /login with a redirect remembers it in a short-lived httpOnly cookie', async () => {
      const res = await signedOutLoginPage(PRICING);

      expect(loginReturnCookies(res)).toEqual([
        [
          LOGIN_RETURN,
          PRICING_RETURN,
          expect.objectContaining({
            httpOnly: true,
            secure: true,
            path: '/',
            maxAge: 10 * 60 * 1000,
          }),
        ],
      ]);
    });

    it.each(['https://evil.com/pricing', '//evil.com', '/\\evil.com'])(
      'GET /login never remembers a foreign redirect %s',
      async (redirect) => {
        const res = await signedOutLoginPage(redirect);

        expect(loginReturnCookies(res)).toEqual([]);
      }
    );

    it('a Google sign-in from an emailed download link lands on the download', async () => {
      const download = '/api/download/u/abc123';
      const login = await signedOutLoginPage(download);
      expect(loginReturnCookies(login)).toEqual([
        [LOGIN_RETURN, download, expect.objectContaining({ httpOnly: true })],
      ]);
      const res = buildSigninRes();

      await buildSigninController().loginWithGoogle(
        {
          query: { code: 'gauth-code', state: 'google-state' },
          cookies: {
            google_login_state: 'google-state',
            [LOGIN_RETURN]: download,
          },
          headers: {},
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith(download);
    });

    it('a Google sign-in from the limit page lands back on the limit page', async () => {
      const limit = '/limit?kind=card_count';
      const login = await signedOutLoginPage(limit);
      expect(loginReturnCookies(login)).toEqual([
        [LOGIN_RETURN, limit, expect.objectContaining({ httpOnly: true })],
      ]);
      const res = buildSigninRes();

      await buildSigninController().loginWithGoogle(
        {
          query: { code: 'gauth-code', state: 'google-state' },
          cookies: {
            google_login_state: 'google-state',
            [LOGIN_RETURN]: limit,
          },
          headers: {},
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith(limit);
    });

    it('a cancelled Google sign-in bounced to /login?error= keeps the return for the retry', async () => {
      const res = buildSigninRes();
      Object.assign(res, { set: vi.fn(), send: vi.fn() });
      const controller = new UsersController(
        {} as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue(null),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );

      await controller.checkUser(
        {
          query: { error: 'google_signin_failed' },
          body: {},
          cookies: { [LOGIN_RETURN]: PRICING },
          headers: {},
        } as unknown as express.Request,
        res
      );
      const retry = buildSigninRes();
      await buildSigninController().loginWithGoogle(
        {
          query: { code: 'gauth-code', state: 'google-state' },
          cookies: {
            google_login_state: 'google-state',
            [LOGIN_RETURN]: PRICING,
          },
          headers: {},
        } as unknown as express.Request,
        retry
      );

      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(retry.redirect).toHaveBeenCalledWith(PRICING_RETURN);
    });

    it('a password sign-in the login return steers logs via=password', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      try {
        await passwordLogin({ cookies: { [LOGIN_RETURN]: PRICING } });

        const lines = info.mock.calls.filter(([line]) =>
          String(line).startsWith('[login-return]')
        );
        expect(lines).toEqual([
          ['[login-return] used via=password section=pricing'],
        ]);
      } finally {
        info.mockRestore();
      }
    });

    it('GET /login from the register page Log in link remembers /upload', async () => {
      const res = await signedOutLoginPage('/upload');

      expect(loginReturnCookies(res)).toEqual([
        [LOGIN_RETURN, '/upload', expect.objectContaining({ httpOnly: true })],
      ]);
    });

    it('a signed-in GET /login sets no login return', async () => {
      const res = buildSigninRes();
      const controller = new UsersController(
        {} as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue(existingUser),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );

      await controller.checkUser(
        {
          query: { redirect: PRICING },
          body: {},
          cookies: { token: 'session-jwt' },
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith(PRICING_RETURN);
      expect(loginReturnCookies(res)).toEqual([]);
    });

    it('a signed-in GET /login?redirect=/limit goes straight to the limit page', async () => {
      const res = buildSigninRes();
      const controller = new UsersController(
        {} as UsersService,
        {
          getUserFrom: vi.fn().mockResolvedValue(existingUser),
        } as unknown as AuthenticationService,
        {} as ReturnType<typeof import('../data_layer').getDatabase>
      );

      await controller.checkUser(
        {
          query: { redirect: '/limit?kind=file_size' },
          body: {},
          cookies: { token: 'session-jwt' },
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    });

    it.each(['/limitless', '/convert/apkg-to-csv'])(
      'GET /login from a page that is not on the allowlist (%s) remembers nothing',
      async (redirect) => {
        const res = await signedOutLoginPage(redirect);

        expect(loginReturnCookies(res)).toEqual([]);
      }
    );

    it('GET /login for a connector authorize leaves it to the connector cookie', async () => {
      const res = await signedOutLoginPage(AUTHORIZE_URL);

      expect(loginReturnCookies(res)).toEqual([]);
    });

    it('a Google sign-in with a foreign return cookie and no Notion page lands on /upload', async () => {
      MockedNotionRepo.prototype.getNotionData = vi
        .fn()
        .mockResolvedValue(null);
      const res = buildSigninRes();

      await buildSigninController().loginWithGoogle(
        {
          query: { code: 'gauth-code', state: 'google-state' },
          cookies: {
            google_login_state: 'google-state',
            [LOGIN_RETURN]: '//evil.com/pricing',
          },
          headers: {},
        } as unknown as express.Request,
        res
      );

      expect(res.redirect).toHaveBeenCalledWith('/upload');
      expect(res.clearCookie).toHaveBeenCalledWith(
        LOGIN_RETURN,
        expect.anything()
      );
    });

    const providerCallbacks: [
      string,
      (
        res: ReturnType<typeof buildSigninRes>,
        cookies: Record<string, string>
      ) => Promise<unknown>,
    ][] = [
      [
        'Google',
        (res, cookies) =>
          buildSigninController().loginWithGoogle(
            {
              query: { code: 'gauth-code', state: 'google-state' },
              cookies: { google_login_state: 'google-state', ...cookies },
              headers: {},
            } as unknown as express.Request,
            res
          ),
      ],
      [
        'Microsoft',
        (res, cookies) =>
          buildSigninController().loginWithMicrosoft(
            {
              query: { code: 'mauth-code', state: 'microsoft-state' },
              cookies: { microsoft_login_state: 'microsoft-state', ...cookies },
              headers: {},
            } as unknown as express.Request,
            res
          ),
      ],
      [
        'Apple (cross-site form POST)',
        (res, cookies) =>
          buildSigninController().loginWithApple(
            {
              body: { state: 'apple-state', code: 'apple-code' },
              cookies: { apple_login_state: 'apple-state', ...cookies },
              headers: {},
              query: {},
            } as unknown as express.Request,
            res
          ),
      ],
      [
        'Notion',
        (res, cookies) =>
          buildSigninController().loginWithNotion(
            {
              query: { code: 'notion-code', state: 'login:notion-state' },
              cookies: { notion_login_state: 'notion-state', ...cookies },
              headers: {},
            } as unknown as express.Request,
            res
          ),
      ],
    ];

    it.each(providerCallbacks)(
      '%s sign-in lands on /pricing?ref=mcp from the return cookie and clears it',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, { [LOGIN_RETURN]: PRICING });

        expect(res.redirect).toHaveBeenCalledWith(PRICING_RETURN);
        expect(res.clearCookie).toHaveBeenCalledWith(
          LOGIN_RETURN,
          expect.objectContaining({ path: '/' })
        );
      }
    );

    it.each([
      ['google', providerCallbacks[0][1]],
      ['microsoft', providerCallbacks[1][1]],
      ['apple', providerCallbacks[2][1]],
      ['notion', providerCallbacks[3][1]],
    ] as const)(
      'a %s sign-in the login return steers logs one line naming it',
      async (via, signIn) => {
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
          await signIn(buildSigninRes(), { [LOGIN_RETURN]: PRICING });
          await signIn(buildSigninRes(), {
            [RETURN_COOKIE]: AUTHORIZE_URL,
            [LOGIN_RETURN]: PRICING,
          });

          const lines = info.mock.calls.filter(([line]) =>
            String(line).startsWith('[login-return]')
          );
          expect(lines).toEqual([
            [`[login-return] used via=${via} section=pricing`],
          ]);
        } finally {
          info.mockRestore();
        }
      }
    );

    it.each(providerCallbacks)(
      '%s sign-in from /login?redirect=/upload lands on /upload, not /notion',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, { [LOGIN_RETURN]: '/upload' });

        expect(res.redirect).toHaveBeenCalledWith('/upload');
      }
    );

    it.each(providerCallbacks)(
      '%s sign-in from /login?redirect=/limit lands back on the limit page',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, { [LOGIN_RETURN]: '/limit?kind=card_count' });

        expect(res.redirect).toHaveBeenCalledWith('/limit?kind=card_count');
      }
    );

    it.each(providerCallbacks)(
      '%s sign-in from the signed-out limit wall does not land on the limit page',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, { [LOGIN_RETURN]: '/limit?kind=anonymous' });

        expect(res.redirect).toHaveBeenCalledWith('/notion');
      }
    );

    it.each(providerCallbacks)(
      '%s sign-in refuses a foreign return cookie, lands as usual and clears it',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, { [LOGIN_RETURN]: '//evil.com/pricing' });

        expect(res.redirect).toHaveBeenCalledWith('/notion');
        expect(res.clearCookie).toHaveBeenCalledWith(
          LOGIN_RETURN,
          expect.anything()
        );
      }
    );

    it.each(providerCallbacks)(
      '%s sign-in keeps the connector return ahead of the login return and clears both',
      async (_provider, signIn) => {
        const res = buildSigninRes();

        await signIn(res, {
          [RETURN_COOKIE]: AUTHORIZE_URL,
          [LOGIN_RETURN]: PRICING,
        });

        expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
        expect(res.clearCookie).toHaveBeenCalledWith(
          RETURN_COOKIE,
          expect.anything()
        );
        expect(res.clearCookie).toHaveBeenCalledWith(
          LOGIN_RETURN,
          expect.anything()
        );
      }
    );

    it('password login without a redirect falls back to the login return and clears it', async () => {
      const res = await passwordLogin({ cookies: { [LOGIN_RETURN]: PRICING } });

      expect(res.json).toHaveBeenCalledWith({
        token: 'session-jwt',
        redirect: PRICING_RETURN,
      });
      expect(res.clearCookie).toHaveBeenCalledWith(
        LOGIN_RETURN,
        expect.anything()
      );
    });

    it('a magic link login leaves the login return alone, as before', async () => {
      const res = buildSigninRes();

      await buildSigninController().verifyMagicLink(
        {
          params: { token: 'valid-tok' },
          query: {},
          cookies: { ...boundTo('valid-tok'), [LOGIN_RETURN]: PRICING },
        } as unknown as express.Request,
        res,
        vi.fn()
      );

      expect(res.json).toHaveBeenCalledWith({});
      expect(res.clearCookie).not.toHaveBeenCalledWith(
        LOGIN_RETURN,
        expect.anything()
      );
    });

    it('password login with an explicit redirect still wins and clears the login return', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      try {
        const res = await passwordLogin({
          query: { redirect: '/downloads' },
          cookies: { [LOGIN_RETURN]: PRICING },
        });

        expect(res.json).toHaveBeenCalledWith({
          token: 'session-jwt',
          redirect: '/downloads',
        });
        expect(res.clearCookie).toHaveBeenCalledWith(
          LOGIN_RETURN,
          expect.anything()
        );
        const loginReturnLines = info.mock.calls.filter(([line]) =>
          String(line).startsWith('[login-return]')
        );
        expect(loginReturnLines).toEqual([]);
      } finally {
        info.mockRestore();
      }
    });
  });
});

describe('UsersController — provider sign-ins bind the OAuth state to the browser', () => {
  const LOGIN_RETURN = 'login_return';
  const PRICING = '/pricing?ref=mcp';
  const PRICING_RETURN = '/pricing?ref=mcp&r=1';
  const GOOGLE_STATE = 'google_login_state';
  const MICROSOFT_STATE = 'microsoft_login_state';
  const NOTION_STATE = 'notion_login_state';

  const MockedNotionRepo = NotionRepository as MockedClass<
    typeof NotionRepository
  >;
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'google-client');
    vi.stubEnv(
      'GOOGLE_REDIRECT_URI',
      'https://2anki.net/api/users/auth/google'
    );
    vi.stubEnv('MICROSOFT_CLIENT_ID', 'microsoft-client');
    vi.stubEnv(
      'MICROSOFT_REDIRECT_URI',
      'https://2anki.net/api/users/auth/microsoft'
    );
    MockedNotionRepo.prototype.getNotionData = vi
      .fn()
      .mockResolvedValue({ token: 'stored-tok', owner: 5 });
    MockedNotionRepo.prototype.saveNotionToken = vi
      .fn()
      .mockResolvedValue(undefined);
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const existingUser = { id: 5, email: 'u@example.com' };

  const build = () => {
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(existingUser),
      getUserById: vi.fn().mockResolvedValue(existingUser),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      newJWTToken: vi.fn().mockResolvedValue('session-jwt'),
      persistToken: vi.fn().mockResolvedValue(undefined),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      loginWithGoogle: vi
        .fn()
        .mockResolvedValue({ ok: true, email: 'u@example.com', name: 'U' }),
      loginWithMicrosoft: vi.fn().mockResolvedValue({
        subject: 'ms-sub-001',
        email: 'u@example.com',
        name: 'U',
        emailVerified: true,
      }),
      loginWithNotion: vi.fn().mockResolvedValue({
        email: 'u@example.com',
        name: 'U',
        emailVerified: true,
        accessData: {},
      }),
    };
    const recordError = { execute: vi.fn().mockResolvedValue(undefined) };
    const controller = new UsersController(
      userService,
      authService as unknown as AuthenticationService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>,
      recordError as unknown as ConstructorParameters<typeof UsersController>[3]
    );
    return { controller, authService, recordError };
  };

  const buildStateRes = () => {
    const res = {
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      redirect: vi.fn(),
    } as unknown as express.Response & {
      cookie: Mock;
      clearCookie: Mock;
      redirect: Mock;
      status: Mock;
    };
    res.status = vi.fn().mockReturnValue(res);
    return res;
  };

  const sessionCookies = (res: { cookie: Mock }) =>
    res.cookie.mock.calls.filter(([name]) => name === 'token');

  const starts = [
    {
      provider: 'Google',
      start: (c: UsersController, res: express.Response) =>
        c.startGoogleSignIn({} as express.Request, res),
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      cookie: GOOGLE_STATE,
      failure: '/login?error=google_signin_failed',
      envVar: 'GOOGLE_CLIENT_ID',
    },
    {
      provider: 'Microsoft',
      start: (c: UsersController, res: express.Response) =>
        c.startMicrosoftSignIn({} as express.Request, res),
      authorize:
        'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      cookie: MICROSOFT_STATE,
      failure: '/login?error=microsoft_signin_failed',
      envVar: 'MICROSOFT_CLIENT_ID',
    },
  ];

  describe.each(starts)(
    'starting a $provider sign-in',
    ({ start, authorize, cookie, failure, envVar }) => {
      it('sets the state cookie and sends the browser to the provider with the same state', () => {
        const res = buildStateRes();

        start(build().controller, res);

        const location = new URL(res.redirect.mock.calls[0][0]);
        expect(location.origin + location.pathname).toBe(authorize);
        const state = location.searchParams.get('state');
        expect(state).toMatch(/^[0-9a-f-]{36}$/);
        expect(res.cookie).toHaveBeenCalledWith(
          cookie,
          state,
          expect.objectContaining({
            httpOnly: true,
            sameSite: 'lax',
            maxAge: 10 * 60 * 1000,
          })
        );
      });

      it('falls back to the generic sign-in error when the provider is not configured', () => {
        vi.stubEnv(envVar, '');
        const res = buildStateRes();

        start(build().controller, res);

        expect(res.redirect).toHaveBeenCalledWith(failure);
        expect(res.cookie).not.toHaveBeenCalled();
      });
    }
  );

  type Callback = (
    c: UsersController,
    res: express.Response,
    state: unknown,
    cookies: Record<string, unknown>
  ) => Promise<unknown>;

  const callbackRequest = (
    code: string,
    state: unknown,
    cookies: Record<string, unknown>
  ) =>
    ({
      query: { code, state },
      cookies,
      headers: {},
    }) as unknown as express.Request;

  const googleCallback: Callback = (c, res, state, cookies) =>
    c.loginWithGoogle(callbackRequest('gauth-code', state, cookies), res);
  const microsoftCallback: Callback = (c, res, state, cookies) =>
    c.loginWithMicrosoft(callbackRequest('mauth-code', state, cookies), res);
  const notionCallback: Callback = (c, res, state, cookies) =>
    c.loginWithNotion(callbackRequest('notion-code', state, cookies), res);

  describe.each([
    {
      provider: 'Google',
      cookie: GOOGLE_STATE,
      signInAgain: '/login?error=google_signin_expired',
      surface: 'oauth_google',
      exchange: 'loginWithGoogle' as const,
      call: googleCallback,
      stateFor: (nonce: string) => nonce,
    },
    {
      provider: 'Microsoft',
      cookie: MICROSOFT_STATE,
      signInAgain: '/login?error=microsoft_signin_expired',
      surface: 'oauth_microsoft',
      exchange: 'loginWithMicrosoft' as const,
      call: microsoftCallback,
      stateFor: (nonce: string) => nonce,
    },
    {
      provider: 'Notion',
      cookie: NOTION_STATE,
      signInAgain: '/login?error=notion_signin_expired',
      surface: 'oauth_notion',
      exchange: 'loginWithNotion' as const,
      call: notionCallback,
      stateFor: (nonce: string) => 'login:' + nonce,
    },
  ])(
    'the $provider callback',
    ({ cookie, signInAgain, surface, exchange, call, stateFor }) => {
      it.each([
        ['a missing state', undefined, { [cookie]: 'nonce-1' }],
        ['a wrong state', stateFor('nonce-2'), { [cookie]: 'nonce-1' }],
        ['a state with no cookie', stateFor('nonce-1'), {}],
      ])(
        'refuses %s with the sign-in-again message and signs nobody in',
        async (_label, state, cookies) => {
          const { controller, authService, recordError } = build();
          const res = buildStateRes();

          await call(controller, res, state, cookies);

          expect(res.redirect).toHaveBeenCalledWith(signInAgain);
          expect(authService[exchange]).not.toHaveBeenCalled();
          expect(sessionCookies(res)).toEqual([]);
          expect(res.clearCookie).toHaveBeenCalledWith(
            cookie,
            expect.objectContaining({ path: '/' })
          );
          expect(recordError.execute).toHaveBeenCalledWith(
            expect.objectContaining({ surface, code: 'oauth_state_mismatch' })
          );
        }
      );

      it.each([
        [
          'a repeated callback with no state cookie',
          {},
          'oauth_repeat_callback',
        ],
        ['a wrong state', { [cookie]: 'nonce-2' }, 'oauth_state_mismatch'],
      ])(
        'sends a signed-in browser with %s to the signed-in landing and exchanges nothing',
        async (_label, stateCookies, code) => {
          const { controller, authService, recordError } = build();
          const getUserFrom = vi
            .fn()
            .mockResolvedValue({ ...existingUser, owner: existingUser.id });
          Object.assign(authService, { getUserFrom });
          const res = buildStateRes();

          await call(controller, res, stateFor('nonce-1'), {
            ...stateCookies,
            token: 'session-jwt',
            [LOGIN_RETURN]: PRICING,
          });

          expect(getUserFrom).toHaveBeenCalledWith('session-jwt');
          expect(res.redirect).toHaveBeenCalledWith('/notion');
          expect(authService[exchange]).not.toHaveBeenCalled();
          expect(authService.newJWTToken).not.toHaveBeenCalled();
          expect(sessionCookies(res)).toEqual([]);
          expect(recordError.execute).toHaveBeenCalledWith({
            userId: existingUser.id,
            surface,
            code,
            context: expect.objectContaining({ alreadySignedIn: true }),
          });
        }
      );

      it('accepts the matching state, clears its cookie and lands on the login return', async () => {
        const { controller, authService } = build();
        const res = buildStateRes();

        await call(controller, res, stateFor('nonce-1'), {
          [cookie]: 'nonce-1',
          [LOGIN_RETURN]: PRICING,
        });

        expect(authService[exchange]).toHaveBeenCalledTimes(1);
        expect(sessionCookies(res)).toHaveLength(1);
        expect(res.redirect).toHaveBeenCalledWith(PRICING_RETURN);
        expect(res.clearCookie).toHaveBeenCalledWith(
          cookie,
          expect.objectContaining({ path: '/' })
        );
      });
    }
  );

  it.each([
    ['Google', starts[0], googleCallback],
    ['Microsoft', starts[1], microsoftCallback],
  ] as const)(
    'a %s sign-in started here completes with the state it was handed',
    async (_provider, { start, cookie }, callback) => {
      const { controller } = build();
      const startRes = buildStateRes();
      start(controller, startRes);
      const state = new URL(
        startRes.redirect.mock.calls[0][0]
      ).searchParams.get('state');
      const issued = startRes.cookie.mock.calls.find(
        ([name]) => name === cookie
      )?.[1];
      const res = buildStateRes();

      await callback(controller, res, state, {
        [cookie]: issued,
        [LOGIN_RETURN]: PRICING,
      });

      expect(res.redirect).toHaveBeenCalledWith(PRICING_RETURN);
    }
  );
});
