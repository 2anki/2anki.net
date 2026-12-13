import type { INotionNativeConnectRepository } from '../../data_layer/NotionNativeConnectRepository';
import {
  NATIVE_CONNECT_HANDOFF_TTL_MS,
  hashNativeConnectSecret,
  isNativeConnectSecret,
  mintNativeConnectSecret,
} from '../../services/NotionService/nativeConnect';
import { summarizeOutboundError } from '../../services/observability/summarizeOutboundError';

export interface SealedGrantExchange {
  exchangeForSealedGrant(authorizationCode: string): Promise<string>;
}

export type NativeNotionGrantOutcome =
  | { outcome: 'handoff'; handoff: string; owner: number }
  | { outcome: 'invalid_state' }
  | { outcome: 'connect_failed'; owner: number };

export class ReceiveNativeNotionGrantUseCase {
  constructor(
    private readonly attempts: INotionNativeConnectRepository,
    private readonly notion: SealedGrantExchange,
    private readonly now: () => Date
  ) {}

  async execute(
    stateSecret: unknown,
    authorizationCode: string
  ): Promise<NativeNotionGrantOutcome> {
    if (!isNativeConnectSecret(stateSecret)) {
      return { outcome: 'invalid_state' };
    }
    const now = this.now();
    const attempt = await this.attempts.claimState(
      hashNativeConnectSecret(stateSecret),
      now
    );
    if (attempt == null) {
      return { outcome: 'invalid_state' };
    }

    let sealedGrant: string;
    try {
      sealedGrant = await this.notion.exchangeForSealedGrant(authorizationCode);
    } catch (error) {
      console.error(
        '[notion] native connect exchange failed',
        summarizeOutboundError(error)
      );
      await this.attempts.delete(attempt.id);
      return { outcome: 'connect_failed', owner: attempt.owner };
    }

    const handoff = mintNativeConnectSecret();
    await this.attempts.storePendingGrant(attempt.id, {
      handoffHash: hashNativeConnectSecret(handoff),
      pendingGrant: sealedGrant,
      expiresAt: new Date(now.getTime() + NATIVE_CONNECT_HANDOFF_TTL_MS),
    });
    return { outcome: 'handoff', handoff, owner: attempt.owner };
  }
}
