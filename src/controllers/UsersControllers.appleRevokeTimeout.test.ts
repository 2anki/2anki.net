import crypto from 'crypto';
import express from 'express';
import { vi, type Mock, type Mocked, type MockedClass } from 'vitest';

vi.mock('../services/SubscriptionService', () => ({
  __esModule: true,
  default: {
    hasPlanOutOfReach: vi.fn().mockResolvedValue(false),
    cancelUserSubscriptions: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock('../services/observability/instrumentedAxios');
vi.mock('../data_layer/OauthIdentitiesRepository');
vi.mock('../data_layer/NotionRespository');

import UsersController from './UsersControllers';
import UsersService from '../services/UsersService';
import AuthenticationService from '../services/AuthenticationService';
import { APPLE_REVOKE_TIMEOUT_MS } from '../services/AppleTokenRevocationService';
import instrumentedAxios from '../services/observability/instrumentedAxios';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import NotionRepository from '../data_layer/NotionRespository';
import type TokenRepository from '../data_layer/TokenRepository';
import type UsersRepository from '../data_layer/UsersRepository';

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;
const MockedOauthIdentitiesRepo = OauthIdentitiesRepository as MockedClass<
  typeof OauthIdentitiesRepository
>;

const APPLE_REFRESH_TOKEN = 'apple-refresh-timeout-42';
const APPLE_ENV_KEYS = [
  'APPLE_CLIENT_ID',
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY_B64',
] as const;

const savedEnv = Object.fromEntries(
  APPLE_ENV_KEYS.map((key) => [key, process.env[key]])
);

function configureAppleSignIn() {
  const { privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  process.env.APPLE_CLIENT_ID = 'com.example.2anki';
  process.env.APPLE_TEAM_ID = 'TEAMID1234';
  process.env.APPLE_KEY_ID = 'KEYID56789';
  process.env.APPLE_PRIVATE_KEY_B64 = Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  ).toString('base64');
}

function buildRes() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const clearCookie = vi.fn();
  return Object.assign(
    { json, status, clearCookie },
    { locals: { owner: '42' } }
  ) as unknown as express.Response & { status: Mock; clearCookie: Mock };
}

describe('UsersController.deleteAccount when Apple never answers the revoke', () => {
  beforeEach(() => {
    configureAppleSignIn();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockedAxios.post = vi.fn(() => new Promise<never>(() => undefined));
    MockedOauthIdentitiesRepo.prototype.findRefreshTokenByUserAndProvider = vi
      .fn()
      .mockResolvedValue(APPLE_REFRESH_TOKEN);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const key of APPLE_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('deletes the user and answers 200 once the revoke deadline passes', async () => {
    const deleteUser = vi.fn().mockResolvedValue(undefined);
    const userService = {
      getUserById: vi
        .fn()
        .mockResolvedValue({ id: 42, email: 'apple@example.com' }),
      deleteUser,
    } as unknown as UsersService;
    const controller = new UsersController(
      userService,
      new AuthenticationService({} as TokenRepository, {} as UsersRepository),
      {} as ReturnType<typeof import('../data_layer').getDatabase>
    );
    const res = buildRes();

    const deletion = controller.deleteAccount(
      { body: {}, cookies: {}, headers: {}, query: {} } as express.Request,
      res
    );
    await vi.advanceTimersByTimeAsync(APPLE_REVOKE_TIMEOUT_MS);
    await deletion;

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(mockedAxios.post.mock.calls[0][1]).toBe(
      'https://appleid.apple.com/auth/revoke'
    );
    expect(deleteUser).toHaveBeenCalledWith('42', expect.any(NotionRepository));
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
