import { vi, type Mock, type MockedClass } from 'vitest';
import express from 'express';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));
vi.mock('../services/GA4Service', () => ({
  sendSignUpEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));
vi.mock('../data_layer/OauthIdentitiesRepository');

import UsersController from './UsersControllers';
import UsersService from '../services/UsersService';
import type UsersRepository from '../data_layer/UsersRepository';
import type AuthenticationService from '../services/AuthenticationService';
import type { IEmailService } from '../services/EmailService/EmailService';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import { InMemoryMagicTokenRepository } from '../data_layer/MagicTokenRepository';

const NON_EMAIL_VALUES = [
  '+1 555 0100',
  'https://example.com',
  'Jane Doe',
  'janedoe',
  'jane@localhost',
];

const VALID_EMAIL = 'jane@example.com';
const SAMPLE_PW = '12345678';

interface StoredUser {
  id: number;
  email: string;
}

function buildUsersRepository() {
  const rows: StoredUser[] = [];
  const repository = {
    getByEmail: vi.fn(async (email: string) =>
      rows.find((row) => row.email === email.trim().toLowerCase())
    ),
    getById: vi.fn(async (id: string) =>
      rows.find((row) => String(row.id) === String(id))
    ),
    createUserAndSeedFromTombstone: vi.fn(
      async (_name: string, _hash: string, email: string) => {
        const row = { id: rows.length + 1, email };
        rows.push(row);
        return [{ id: row.id }];
      }
    ),
    setDisposableEmail: vi.fn().mockResolvedValue(1),
    markEmailVerifiedKeepingPaidAccess: vi.fn().mockResolvedValue(1),
    markEmailVerifiedEndingEarlierAccess: vi.fn().mockResolvedValue(1),
  };
  return { repository, rows };
}

function buildRes() {
  const res = {
    redirect: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    send: vi.fn(),
    json: vi.fn(),
  } as unknown as express.Response & {
    redirect: Mock;
    status: Mock;
    json: Mock;
    send: Mock;
  };
  res.status = vi.fn().mockReturnValue(res);
  return res;
}

function buildController(email: string) {
  const { repository, rows } = buildUsersRepository();
  const userService = new UsersService(
    repository as unknown as UsersRepository,
    { sendMagicLinkEmail: vi.fn() } as unknown as IEmailService,
    new InMemoryMagicTokenRepository()
  );
  const persistToken = vi.fn().mockResolvedValue(undefined);
  const authService = {
    getHashPassword: vi.fn().mockReturnValue('hashed'),
    newJWTToken: vi.fn().mockResolvedValue(null),
    persistToken,
    loginWithGoogle: vi
      .fn()
      .mockResolvedValue({ ok: true, email, name: 'Jane' }),
    loginWithMicrosoft: vi.fn().mockResolvedValue({
      subject: 'ms-subject',
      email,
      name: 'Jane',
      emailVerified: true,
    }),
    loginWithApple: vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-subject',
      email,
      emailVerified: true,
    }),
    verifyAppleIdentityToken: vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-native-subject',
      email,
    }),
    loginWithNotion: vi.fn().mockResolvedValue({
      email,
      name: 'Jane',
      emailVerified: true,
      accessData: {},
    }),
  } as unknown as AuthenticationService;
  const controller = new UsersController(
    userService,
    authService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>
  );
  return { controller, rows, persistToken };
}

type Controller = ReturnType<typeof buildController>['controller'];

const OAUTH_PATHS: Array<
  [string, (controller: Controller, res: express.Response) => Promise<unknown>]
> = [
  [
    'Google',
    (controller, res) =>
      controller.loginWithGoogle(
        {
          query: { code: 'code', state: 'google-state' },
          cookies: { google_login_state: 'google-state' },
          headers: {},
        } as unknown as express.Request,
        res
      ),
  ],
  [
    'Microsoft',
    (controller, res) =>
      controller.loginWithMicrosoft(
        {
          query: { code: 'code', state: 'microsoft-state' },
          cookies: { microsoft_login_state: 'microsoft-state' },
          headers: {},
        } as unknown as express.Request,
        res
      ),
  ],
  [
    'Apple',
    (controller, res) =>
      controller.loginWithApple(
        {
          body: { code: 'code', state: 'apple-state' },
          cookies: { apple_login_state: 'apple-state' },
          headers: {},
          query: {},
        } as unknown as express.Request,
        res
      ),
  ],
  [
    'native app Apple',
    (controller, res) =>
      controller.loginWithAppleNative(
        {
          body: { identityToken: 'identity-token' },
          cookies: {},
          headers: {},
          query: {},
        } as unknown as express.Request,
        res
      ),
  ],
  [
    'Notion',
    (controller, res) =>
      controller.loginWithNotion(
        {
          query: { code: 'code', state: 'login:notion-state' },
          cookies: { notion_login_state: 'notion-state' },
          headers: {},
        } as unknown as express.Request,
        res
      ),
  ],
];

describe('account creation refuses a value that is not an email', () => {
  const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
    typeof OauthIdentitiesRepository
  >;

  beforeEach(() => {
    MockedOauthIdentitiesRepo.prototype.findByProviderAndSubject = vi
      .fn()
      .mockResolvedValue(null);
    MockedOauthIdentitiesRepo.prototype.link = vi
      .fn()
      .mockResolvedValue(undefined);
  });

  describe.each(OAUTH_PATHS)('%s sign-in', (_provider, signIn) => {
    it.each(NON_EMAIL_VALUES)(
      'creates no account and no session for %j',
      async (value) => {
        const { controller, rows, persistToken } = buildController(value);

        await signIn(controller, buildRes());

        expect(rows).toEqual([]);
        expect(persistToken).not.toHaveBeenCalled();
      }
    );

    it('still creates an account for a real address', async () => {
      const { controller, rows } = buildController(VALID_EMAIL);

      await signIn(controller, buildRes());

      expect(rows).toEqual([{ id: 1, email: VALID_EMAIL }]);
    });
  });

  describe('password sign-up', () => {
    it.each(NON_EMAIL_VALUES)(
      'answers %j with invalid_email',
      async (value) => {
        const { controller, rows } = buildController(VALID_EMAIL);
        const res = buildRes();

        await controller.register(
          {
            body: { email: value, password: SAMPLE_PW },
            query: {},
            cookies: {},
            headers: {},
          } as unknown as express.Request,
          res,
          vi.fn()
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'invalid_email' })
        );
        expect(rows).toEqual([]);
      }
    );
  });

  describe('email sign-in link', () => {
    it.each(NON_EMAIL_VALUES)(
      'answers %j with invalid_email',
      async (value) => {
        const { controller, rows } = buildController(VALID_EMAIL);
        const res = buildRes();

        await controller.requestMagicLink(
          {
            body: { email: value },
            query: {},
            cookies: {},
            headers: {},
          } as unknown as express.Request,
          res,
          vi.fn()
        );

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ code: 'invalid_email' })
        );
        expect(rows).toEqual([]);
      }
    );
  });
});
