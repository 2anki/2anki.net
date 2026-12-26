import crypto from 'crypto';
import { vi, type Mocked } from 'vitest';

import { DeleteInactiveUsersUseCase } from './DeleteInactiveUsersUseCase';
import { InMemoryInactivityEmailRepository } from '../../data_layer/InactivityEmailRepository';
import { InMemorySuppressionEventsRepository } from '../../data_layer/SuppressionEventsRepository';
import type TokenRepository from '../../data_layer/TokenRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import AuthenticationService from '../../services/AuthenticationService';
import { AppleTokenRevocationService } from '../../services/AppleTokenRevocationService';
import instrumentedAxios from '../../services/observability/instrumentedAxios';

vi.mock('../../services/observability/instrumentedAxios');

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

const APPLE_USER_ID = 21;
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

function buildUseCase() {
  const inactivity = new InMemoryInactivityEmailRepository();
  inactivity.seedUsersToDelete([
    { id: APPLE_USER_ID, email: 'apple-idle@example.com' },
  ]);
  const deleter = { deleteUser: vi.fn().mockResolvedValue(undefined) };
  const appleTokens = new AppleTokenRevocationService(
    {
      findRefreshTokenByUserAndProvider: vi
        .fn()
        .mockResolvedValue('apple-refresh-dry-run'),
    },
    new AuthenticationService({} as TokenRepository, {} as UsersRepository),
    'inactive_deletion'
  );
  const revokeForUser = vi.spyOn(appleTokens, 'revokeForUser');
  const useCase = new DeleteInactiveUsersUseCase(
    inactivity,
    deleter,
    new InMemorySuppressionEventsRepository(),
    appleTokens
  );
  return { useCase, deleter, revokeForUser };
}

describe('DeleteInactiveUsersUseCase dry run and Apple', () => {
  beforeEach(() => {
    configureAppleSignIn();
    mockedAxios.post = vi.fn().mockResolvedValue({ status: 200, data: {} });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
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

  it('makes no Apple revoke call on a dry run', async () => {
    const { useCase, deleter, revokeForUser } = buildUseCase();

    const result = await useCase.execute(true);

    expect(result).toEqual({ count: 1, dryRun: true });
    expect(revokeForUser).not.toHaveBeenCalled();
    expect(mockedAxios.post).not.toHaveBeenCalled();
    expect(deleter.deleteUser).not.toHaveBeenCalled();
  });

  it('does call Apple for the same user on a real run, so the dry-run silence is meaningful', async () => {
    const { useCase, revokeForUser } = buildUseCase();

    await useCase.execute(false);

    expect(revokeForUser).toHaveBeenCalledWith(APPLE_USER_ID);
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(mockedAxios.post.mock.calls[0][1]).toBe(
      'https://appleid.apple.com/auth/revoke'
    );
  });
});
