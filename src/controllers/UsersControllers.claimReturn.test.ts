import { vi, type Mock, type MockedClass } from 'vitest';
import express from 'express';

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

vi.mock('../lib/misc/hashToken', () => ({
  __esModule: true,
  default: vi.fn().mockReturnValue('hashed-token'),
}));

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../lib/featureFlags/getFeatureFlag', () => ({
  getFeatureFlag: vi.fn().mockResolvedValue(false),
}));

vi.mock('../data_layer/UsersRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      setSignupCountryIfMissing: vi.fn().mockResolvedValue(undefined),
      getSignupCountry: vi.fn().mockResolvedValue(null),
      getById: vi.fn().mockResolvedValue({ patreon: false }),
    };
  }),
}));

vi.mock('../data_layer/OauthIdentitiesRepository');
vi.mock('../data_layer/NotionRespository');

import UsersController from './UsersControllers';
import UsersService from '../services/UsersService';
import AuthenticationService from '../services/AuthenticationService';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import NotionRepository from '../data_layer/NotionRespository';
import { LOGIN_RETURN_COOKIE } from '../lib/auth/loginReturn';

describe('UsersController — an account-claim sign-in returns to the claim page', () => {
  const CLAIM_PATH = '/account/claim';

  const MockedNotionRepo = NotionRepository as MockedClass<
    typeof NotionRepository
  >;
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    vi.stubEnv('THE_HASHING_SECRET', 'controller-test-secret');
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

  const buildController = () => {
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(existingUser),
      getUserById: vi.fn().mockResolvedValue(existingUser),
      markEmailVerified: vi.fn().mockResolvedValue(1),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      isValidLogin: vi.fn().mockReturnValue(true),
      newJWTToken: vi.fn().mockResolvedValue('session-jwt'),
      persistToken: vi.fn().mockResolvedValue(undefined),
      getHashPassword: vi.fn().mockReturnValue('hashed'),
      loginWithGoogle: vi
        .fn()
        .mockResolvedValue({ ok: true, email: 'u@example.com', name: 'U' }),
    } as unknown as AuthenticationService;
    return new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
  };

  const buildRes = () => {
    const res = {
      json: vi.fn(),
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

  it('a Google sign-in carrying the claim return cookie lands on /account/claim', async () => {
    const res = buildRes();

    await buildController().loginWithGoogle(
      {
        query: { code: 'gauth-code', state: 'google-state' },
        cookies: {
          google_login_state: 'google-state',
          [LOGIN_RETURN_COOKIE]: CLAIM_PATH,
        },
        headers: {},
      } as unknown as express.Request,
      res
    );

    expect(res.redirect).toHaveBeenCalledWith(CLAIM_PATH);
  });
});
