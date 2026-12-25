import crypto from 'crypto';
import { vi, type Mocked, type MockInstance } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';

import { scheduleInactiveUserDeletions } from './scheduleInactiveUserDeletions';
import { DeleteInactiveUsersUseCase } from '../../../usecases/ops/DeleteInactiveUsersUseCase';
import { InMemoryInactivityEmailRepository } from '../../../data_layer/InactivityEmailRepository';
import { InMemorySuppressionEventsRepository } from '../../../data_layer/SuppressionEventsRepository';
import type TokenRepository from '../../../data_layer/TokenRepository';
import type UsersRepository from '../../../data_layer/UsersRepository';
import AuthenticationService from '../../../services/AuthenticationService';
import {
  APPLE_REVOKE_TIMEOUT_MS,
  AppleTokenRevocationService,
} from '../../../services/AppleTokenRevocationService';
import instrumentedAxios from '../../../services/observability/instrumentedAxios';

vi.mock('../../../services/observability/instrumentedAxios');

const mockedAxios = instrumentedAxios as Mocked<typeof instrumentedAxios>;

const APPLE_USER_ID = 7;
const PLAIN_USER_ID = 8;
const APPLE_REFRESH_TOKEN = 'apple-refresh-inactive-7f3a';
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

function storedAppleTokens(tokensByUser: Record<number, string>) {
  return {
    findRefreshTokenByUserAndProvider: vi.fn(
      async (userId: number, provider: string) =>
        provider === 'apple' ? (tokensByUser[userId] ?? null) : null
    ),
  };
}

function buildJob(tokensByUser: Record<number, string>) {
  const inactivity = new InMemoryInactivityEmailRepository();
  inactivity.seedUsersToDelete([
    { id: APPLE_USER_ID, email: 'apple-user@example.com' },
    { id: PLAIN_USER_ID, email: 'plain-user@example.com' },
  ]);
  const deletedUserIds: string[] = [];
  const deleter = {
    deleteUser: vi.fn(async (owner: string) => {
      deletedUserIds.push(owner);
    }),
  };
  const appleTokens = new AppleTokenRevocationService(
    storedAppleTokens(tokensByUser),
    new AuthenticationService({} as TokenRepository, {} as UsersRepository),
    'inactive_deletion'
  );
  const useCase = new DeleteInactiveUsersUseCase(
    inactivity,
    deleter,
    new InMemorySuppressionEventsRepository(),
    appleTokens
  );
  return { useCase, deletedUserIds };
}

async function runDailyJob(useCase: DeleteInactiveUsersUseCase) {
  const handle = await scheduleInactiveUserDeletions(useCase, {
    intervalMs: 24 * 60 * 60 * 1000,
    lastRunAt: async () => null,
  });
  clearInterval(handle);
}

function revokeRequestBodies(): string[] {
  return mockedAxios.post.mock.calls.map((call) => String(call[2]));
}

function loggedText(spies: MockInstance[]): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => JSON.stringify(args))
    .join('\n');
}

describe('scheduleInactiveUserDeletions: Apple token revocation', () => {
  let logSpies: MockInstance[];
  let warnSpy: MockInstance;

  beforeEach(() => {
    configureAppleSignIn();
    mockedAxios.post = vi.fn().mockResolvedValue({ status: 200, data: {} });
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    logSpies = [
      warnSpy,
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
    ];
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

  it('revokes the stored Apple refresh token of an inactive user it deletes', async () => {
    const { useCase, deletedUserIds } = buildJob({
      [APPLE_USER_ID]: APPLE_REFRESH_TOKEN,
    });

    await runDailyJob(useCase);

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(mockedAxios.post.mock.calls[0][1]).toBe(
      'https://appleid.apple.com/auth/revoke'
    );
    expect(revokeRequestBodies()[0]).toContain(`token=${APPLE_REFRESH_TOKEN}`);
    expect(deletedUserIds).toEqual([
      String(APPLE_USER_ID),
      String(PLAIN_USER_ID),
    ]);
  });

  it('makes no Apple call when no inactive user signed in with Apple', async () => {
    const { useCase, deletedUserIds } = buildJob({});

    await runDailyJob(useCase);

    expect(mockedAxios.post).not.toHaveBeenCalled();
    expect(deletedUserIds).toEqual([
      String(APPLE_USER_ID),
      String(PLAIN_USER_ID),
    ]);
  });

  it('still deletes the user when Apple answers with a server error, and logs it without the token', async () => {
    mockedAxios.post = vi.fn().mockRejectedValue(
      new AxiosError(
        'Service Unavailable',
        'ERR_BAD_RESPONSE',
        undefined,
        {},
        {
          status: 503,
          statusText: 'Service Unavailable',
          data: { token: APPLE_REFRESH_TOKEN },
          headers: {},
          config: { headers: new AxiosHeaders() },
        }
      )
    );
    const { useCase, deletedUserIds } = buildJob({
      [APPLE_USER_ID]: APPLE_REFRESH_TOKEN,
    });

    await runDailyJob(useCase);

    expect(deletedUserIds).toEqual([
      String(APPLE_USER_ID),
      String(PLAIN_USER_ID),
    ]);
    expect(warnSpy).toHaveBeenCalledWith('[apple-revoke] token not revoked', {
      userId: APPLE_USER_ID,
      trigger: 'inactive_deletion',
    });
    expect(loggedText(logSpies)).not.toContain(APPLE_REFRESH_TOKEN);
  });

  it('still deletes the user when Apple never answers, and logs the timeout without the token', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mockedAxios.post = vi.fn(() => new Promise<never>(() => undefined));
    const { useCase, deletedUserIds } = buildJob({
      [APPLE_USER_ID]: APPLE_REFRESH_TOKEN,
    });

    const run = runDailyJob(useCase);
    await vi.advanceTimersByTimeAsync(APPLE_REVOKE_TIMEOUT_MS);
    await run;

    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(deletedUserIds).toEqual([
      String(APPLE_USER_ID),
      String(PLAIN_USER_ID),
    ]);
    expect(warnSpy).toHaveBeenCalledWith('[apple-revoke] token revoke failed', {
      userId: APPLE_USER_ID,
      trigger: 'inactive_deletion',
      cause: 'timeout',
    });
    expect(loggedText(logSpies)).not.toContain(APPLE_REFRESH_TOKEN);
  });

  it('skips the Apple call and still deletes when Sign in with Apple is not configured', async () => {
    delete process.env.APPLE_CLIENT_ID;
    const { useCase, deletedUserIds } = buildJob({
      [APPLE_USER_ID]: APPLE_REFRESH_TOKEN,
    });

    await runDailyJob(useCase);

    expect(mockedAxios.post).not.toHaveBeenCalled();
    expect(deletedUserIds).toEqual([
      String(APPLE_USER_ID),
      String(PLAIN_USER_ID),
    ]);
    expect(warnSpy).toHaveBeenCalledWith('[apple-revoke] token not revoked', {
      userId: APPLE_USER_ID,
      trigger: 'inactive_deletion',
    });
  });
});
