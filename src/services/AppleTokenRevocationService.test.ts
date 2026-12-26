import crypto from 'crypto';
import { vi, type Mocked } from 'vitest';

import { AppleTokenRevocationService } from './AppleTokenRevocationService';
import AuthenticationService from './AuthenticationService';
import instrumentedAxios from './observability/instrumentedAxios';
import type TokenRepository from '../data_layer/TokenRepository';
import type UsersRepository from '../data_layer/UsersRepository';

vi.mock('./observability/instrumentedAxios');

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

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

function appleAuthentication() {
  return new AuthenticationService(
    {} as TokenRepository,
    {} as UsersRepository
  );
}

describe('AppleTokenRevocationService', () => {
  beforeEach(() => {
    configureAppleSignIn();
    mockedAxios.post = vi.fn().mockResolvedValue({ status: 200, data: {} });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of APPLE_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('logs a successful revoke with the user and trigger, never the token', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const service = new AppleTokenRevocationService(
      {
        findRefreshTokenByUserAndProvider: vi
          .fn()
          .mockResolvedValue('apple-refresh-ok'),
      },
      appleAuthentication(),
      'account_deletion'
    );

    await service.revokeForUser(42);

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(mockedAxios.post.mock.calls[0][1]).toBe(
      'https://appleid.apple.com/auth/revoke'
    );
    expect(String(mockedAxios.post.mock.calls[0][2])).toContain(
      'token=apple-refresh-ok'
    );
    expect(info).toHaveBeenCalledWith('[apple-revoke] token revoked', {
      userId: 42,
      trigger: 'account_deletion',
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain('apple-refresh-ok');
  });

  it('resolves and logs a summary when reading the stored token fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new AppleTokenRevocationService(
      {
        findRefreshTokenByUserAndProvider: vi
          .fn()
          .mockRejectedValue(new Error('connection refused')),
      },
      appleAuthentication(),
      'inactive_deletion'
    );

    await expect(service.revokeForUser(9)).resolves.toBeUndefined();

    expect(mockedAxios.post).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      '[apple-revoke] token revoke failed',
      expect.objectContaining({
        userId: 9,
        trigger: 'inactive_deletion',
        cause: expect.objectContaining({ message: 'connection refused' }),
      })
    );
  });
});
