import { vi, type Mock, type MockedClass } from 'vitest';
import express from 'express';

vi.mock('../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
    subscriptions: { retrieve: vi.fn(), cancel: vi.fn(), update: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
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
      getById: vi.fn().mockResolvedValue({ patreon: false }),
    };
  }),
}));

vi.mock('../data_layer/OauthIdentitiesRepository');
vi.mock('../data_layer/NotionRespository');

import UsersController from './UsersControllers';
import type UsersService from '../services/UsersService';
import type AuthenticationService from '../services/AuthenticationService';
import NotionRepository from '../data_layer/NotionRespository';

const AUTHORIZE_URL =
  '/mcp/authorize?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=s1&code_challenge=abc&code_challenge_method=S256';
const RETURN_COOKIE = 'mcp_login_return';

const MockedNotionRepo = NotionRepository as MockedClass<
  typeof NotionRepository
>;

beforeEach(() => {
  vi.stubEnv('THE_HASHING_SECRET', 'controller-test-secret');
  MockedNotionRepo.prototype.saveNotionToken = vi
    .fn()
    .mockResolvedValue(undefined);
});

describe('UsersController.loginWithNotion from a connector authorize screen', () => {
  const buildConnectorSignin = (order: string[] = []) => {
    const existingUser = { id: 5, email: 'u@example.com' };
    const userService = {
      getUserFrom: vi.fn().mockResolvedValue(existingUser),
      getUserById: vi.fn().mockResolvedValue(existingUser),
      markEmailVerified: vi.fn(async () => {
        order.push('confirmed');
        return true;
      }),
      updateLastLoginAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as UsersService;
    const authService = {
      newJWTToken: vi.fn().mockResolvedValue('session-jwt'),
      persistToken: vi.fn(async () => {
        order.push('session');
      }),
      loginWithNotion: vi.fn().mockResolvedValue({
        email: 'u@example.com',
        name: 'U',
        emailVerified: true,
        accessData: {},
      }),
    } as unknown as AuthenticationService;
    const controller = new UsersController(
      userService,
      authService,
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = {
      cookie: vi.fn(),
      clearCookie: vi.fn(),
      redirect: vi.fn(),
      send: vi.fn(),
    } as unknown as express.Response & { redirect: Mock; status: Mock };
    res.status = vi.fn().mockReturnValue(res);
    const signIn = () =>
      controller.loginWithNotion(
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
    return { userService, res, signIn };
  };

  it('confirms a Notion-verified address and still returns to the authorize URL', async () => {
    const { userService, res, signIn } = buildConnectorSignin();

    await signIn();

    expect(userService.markEmailVerified).toHaveBeenCalledWith('5', 'notion');
    expect(res.redirect).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it('confirms the address before it creates the session', async () => {
    const order: string[] = [];
    const { signIn } = buildConnectorSignin(order);

    await signIn();

    expect(order).toEqual(['confirmed', 'session']);
  });
});
