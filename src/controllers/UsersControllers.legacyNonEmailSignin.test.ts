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
vi.mock('../data_layer/NotionRespository');

import UsersController from './UsersControllers';
import UsersService from '../services/UsersService';
import type UsersRepository from '../data_layer/UsersRepository';
import type AuthenticationService from '../services/AuthenticationService';
import type { IEmailService } from '../services/EmailService/EmailService';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import NotionRepository from '../data_layer/NotionRespository';
import { InMemoryMagicTokenRepository } from '../data_layer/MagicTokenRepository';
import type { RecordUserVisibleErrorUseCase } from '../usecases/observability/RecordUserVisibleErrorUseCase';

const LEGACY_ROW = { id: 7, email: 'jane doe' };
const PROVIDER_VALUE = 'Jane Doe';

function buildController() {
  const rows = [{ ...LEGACY_ROW }];
  const repository = {
    getByEmail: vi.fn(async (email: string) =>
      rows.find((row) => row.email === email.trim().toLowerCase())
    ),
    getById: vi.fn(async (id: string) =>
      rows.find((row) => String(row.id) === String(id))
    ),
    createUserAndSeedFromTombstone: vi.fn(),
    setDisposableEmail: vi.fn().mockResolvedValue(1),
    updateLastLoginAt: vi.fn().mockResolvedValue(1),
    markEmailVerifiedKeepingPaidAccess: vi.fn().mockResolvedValue(1),
    markEmailVerifiedEndingEarlierAccess: vi.fn().mockResolvedValue(1),
  };
  const userService = new UsersService(
    repository as unknown as UsersRepository,
    { sendMagicLinkEmail: vi.fn() } as unknown as IEmailService,
    new InMemoryMagicTokenRepository()
  );
  const newJWTToken = vi.fn().mockResolvedValue('session-token');
  const authService = {
    getHashPassword: vi.fn().mockReturnValue('hashed'),
    newJWTToken,
    persistToken: vi.fn().mockResolvedValue(undefined),
    loginWithGoogle: vi
      .fn()
      .mockResolvedValue({ ok: true, email: PROVIDER_VALUE, name: 'Jane' }),
    loginWithMicrosoft: vi.fn().mockResolvedValue({
      subject: 'ms-subject',
      email: PROVIDER_VALUE,
      name: 'Jane',
      emailVerified: true,
    }),
    loginWithApple: vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-subject',
      email: PROVIDER_VALUE,
      emailVerified: true,
    }),
    verifyAppleIdentityToken: vi.fn().mockResolvedValue({
      ok: true,
      subject: 'apple-native-subject',
      email: PROVIDER_VALUE,
    }),
    loginWithNotion: vi.fn().mockResolvedValue({
      email: PROVIDER_VALUE,
      name: 'Jane',
      emailVerified: true,
      accessData: {},
    }),
  } as unknown as AuthenticationService;
  const recordError = { execute: vi.fn().mockResolvedValue(undefined) };
  const controller = new UsersController(
    userService,
    authService,
    {} as ReturnType<typeof import('../data_layer').getDatabase>,
    recordError as unknown as RecordUserVisibleErrorUseCase
  );
  return { controller, repository, newJWTToken, recordError };
}

type Controller = ReturnType<typeof buildController>['controller'];

function buildRes() {
  const res = {
    redirect: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn(),
    send: vi.fn(),
    json: vi.fn(),
  } as unknown as express.Response & { redirect: Mock; status: Mock };
  res.status = vi.fn().mockReturnValue(res);
  return res;
}

const PATHS: Array<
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

describe('an existing account stored with a non-email address', () => {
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
    const MockedNotionRepo = NotionRepository as MockedClass<
      typeof NotionRepository
    >;
    MockedNotionRepo.prototype.getNotionData = vi.fn().mockResolvedValue(null);
    MockedNotionRepo.prototype.saveNotionToken = vi
      .fn()
      .mockResolvedValue(true);
  });

  describe.each(PATHS)('%s sign-in', (_provider, signIn) => {
    it('signs in to that account instead of refusing it', async () => {
      const { controller, repository, newJWTToken, recordError } =
        buildController();
      const res = buildRes();

      await signIn(controller, res);

      expect(newJWTToken).toHaveBeenCalledWith(
        LEGACY_ROW.id,
        expect.any(String)
      );
      expect(repository.createUserAndSeedFromTombstone).not.toHaveBeenCalled();
      expect(res.redirect).not.toHaveBeenCalledWith(
        expect.stringContaining('_email_invalid')
      );
      expect(recordError.execute).not.toHaveBeenCalledWith(
        expect.objectContaining({ code: 'oauth_email_invalid' })
      );
    });
  });
});
