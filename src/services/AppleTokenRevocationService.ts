import { getDatabase } from '../data_layer';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import TokenRepository from '../data_layer/TokenRepository';
import UsersRepository from '../data_layer/UsersRepository';
import type { UsersId } from '../data_layer/public/Users';
import AuthenticationService from './AuthenticationService';
import { summarizeOutboundError } from './observability/summarizeOutboundError';

export const APPLE_REVOKE_TIMEOUT_MS = 5000;

export type AppleRevokeTrigger = 'account_deletion' | 'inactive_deletion';

export interface AppleRefreshTokenReader {
  findRefreshTokenByUserAndProvider(
    userId: UsersId,
    provider: string
  ): Promise<string | null>;
}

export interface AppleTokenRevoker {
  revokeAppleToken(refreshToken: string): Promise<boolean>;
}

export interface AppleTokenRevocation {
  revokeForUser(userId: number): Promise<void>;
}

class AppleRevokeTimeout extends Error {}

export class AppleTokenRevocationService implements AppleTokenRevocation {
  constructor(
    private readonly tokens: AppleRefreshTokenReader,
    private readonly apple: AppleTokenRevoker,
    private readonly trigger: AppleRevokeTrigger,
    private readonly timeoutMs = APPLE_REVOKE_TIMEOUT_MS
  ) {}

  async revokeForUser(userId: number): Promise<void> {
    const context = { userId, trigger: this.trigger };
    try {
      const refreshToken = await this.tokens.findRefreshTokenByUserAndProvider(
        userId as UsersId,
        'apple'
      );
      if (refreshToken == null) {
        return;
      }
      const revoked = await this.withinTimeout(
        this.apple.revokeAppleToken(refreshToken)
      );
      if (revoked) {
        console.info('[apple-revoke] token revoked', context);
      } else {
        console.warn('[apple-revoke] token not revoked', context);
      }
    } catch (error) {
      console.warn('[apple-revoke] token revoke failed', {
        ...context,
        cause:
          error instanceof AppleRevokeTimeout
            ? 'timeout'
            : summarizeOutboundError(error),
      });
    }
  }

  private async withinTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AppleRevokeTimeout()),
        this.timeoutMs
      );
    });
    try {
      return await Promise.race([work, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export const appleTokenRevocationOnDefaultDatabase = (
  trigger: AppleRevokeTrigger
): AppleTokenRevocation => {
  const database = getDatabase();
  return new AppleTokenRevocationService(
    new OauthIdentitiesRepository(database),
    new AuthenticationService(
      new TokenRepository(database),
      new UsersRepository(database)
    ),
    trigger
  );
};
