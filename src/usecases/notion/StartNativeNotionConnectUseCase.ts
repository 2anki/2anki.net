import type { INotionNativeConnectRepository } from '../../data_layer/NotionNativeConnectRepository';
import {
  NATIVE_CONNECT_MAX_OPEN_ATTEMPTS,
  NATIVE_CONNECT_STATE_TTL_MS,
  hashNativeConnectSecret,
  mintNativeConnectSecret,
} from '../../services/NotionService/nativeConnect';

export class StartNativeNotionConnectUseCase {
  constructor(
    private readonly attempts: INotionNativeConnectRepository,
    private readonly now: () => Date
  ) {}

  async execute(owner: number, challenge: string): Promise<string> {
    const now = this.now();
    await this.attempts.deleteExpired(now);

    const stateSecret = mintNativeConnectSecret();
    await this.attempts.create({
      owner,
      stateHash: hashNativeConnectSecret(stateSecret),
      challenge,
      expiresAt: new Date(now.getTime() + NATIVE_CONNECT_STATE_TTL_MS),
    });
    await this.attempts.deleteOldestForOwner(
      owner,
      NATIVE_CONNECT_MAX_OPEN_ATTEMPTS
    );
    return stateSecret;
  }
}
