import type { INotionNativeConnectRepository } from '../../data_layer/NotionNativeConnectRepository';
import {
  NATIVE_CONNECT_MAX_FAILED_COMPLETIONS,
  hashNativeConnectSecret,
  isNativeConnectSecret,
  isNativeConnectVerifier,
  verifierAnswersChallenge,
} from '../../services/NotionService/nativeConnect';

export interface SealedGrantStore {
  saveSealedGrant(owner: number, sealedGrant: string): Promise<void>;
}

export type NativeNotionCompletionRefusal =
  | 'malformed'
  | 'unknown_handoff'
  | 'expired'
  | 'owner_mismatch'
  | 'verifier_mismatch'
  | 'already_completed';

export type NativeNotionCompletion =
  | { saved: true }
  | { saved: false; reason: NativeNotionCompletionRefusal };

const refused = (
  reason: NativeNotionCompletionRefusal
): NativeNotionCompletion => ({ saved: false, reason });

export class CompleteNativeNotionConnectUseCase {
  constructor(
    private readonly attempts: INotionNativeConnectRepository,
    private readonly notion: SealedGrantStore,
    private readonly now: () => Date
  ) {}

  async execute(
    owner: number,
    handoff: unknown,
    verifier: unknown
  ): Promise<NativeNotionCompletion> {
    if (!isNativeConnectSecret(handoff) || !isNativeConnectVerifier(verifier)) {
      return refused('malformed');
    }
    const handoffHash = hashNativeConnectSecret(handoff);
    const attempt = await this.attempts.findByHandoffHash(handoffHash);
    if (attempt?.pendingGrant == null) {
      return refused('unknown_handoff');
    }
    if (attempt.expiresAt.getTime() <= this.now().getTime()) {
      await this.attempts.delete(attempt.id);
      return refused('expired');
    }
    if (attempt.owner !== Number(owner)) {
      await this.attempts.delete(attempt.id);
      return refused('owner_mismatch');
    }
    if (!verifierAnswersChallenge(verifier, attempt.challenge)) {
      const failures = await this.attempts.recordFailedCompletion(attempt.id);
      if (failures >= NATIVE_CONNECT_MAX_FAILED_COMPLETIONS) {
        await this.attempts.delete(attempt.id);
      }
      return refused('verifier_mismatch');
    }
    const consumed = await this.attempts.consume(attempt.id, handoffHash);
    if (!consumed) {
      return refused('already_completed');
    }
    await this.notion.saveSealedGrant(attempt.owner, attempt.pendingGrant);
    return { saved: true };
  }
}
