import type { Knex } from 'knex';
import type { UsersId } from '../../data_layer/public/Users';
import hmacToken from '../../lib/misc/hmacToken';
import type {
  AnonymousPass,
  IAnonymousPassRepository,
} from '../../data_layer/AnonymousPassRepository';
import type { IPassClaimTokensRepository } from '../../data_layer/PassClaimTokensRepository';
import type { ISubscriptionClaimAuditRepository } from '../../data_layer/SubscriptionClaimAuditRepository';
import type {
  IUserPassRepository,
  PassKind,
} from '../../data_layer/UserPassRepository';
import { PASS_DURATION_MS, isAnonymousPassKind } from './passDurations';

export type ConfirmPassOutcome =
  | { success: true; passKind: PassKind; expiresAt: Date }
  | {
      success: false;
      reason: 'invalid_token' | 'already_claimed' | 'pass_expired';
    };

type ClaimAndGrantResult =
  | { outcome: 'granted'; expiresAt: Date }
  | { outcome: 'not_claimed' }
  | { outcome: 'ended' };

export class ConfirmPassClaimUseCase {
  constructor(
    private readonly db: Knex,
    private readonly tokensRepo: IPassClaimTokensRepository,
    private readonly anonPassRepo: IAnonymousPassRepository,
    private readonly userPassRepo: IUserPassRepository,
    private readonly auditRepo: ISubscriptionClaimAuditRepository
  ) {}

  async execute(
    userId: number,
    rawToken: string,
    ipHash: string,
    emailHashValue: string
  ): Promise<ConfirmPassOutcome> {
    const audit = (outcome: string) =>
      this.auditRepo.insert({
        user_id: userId as UsersId,
        email_hash: emailHashValue,
        ip_hash: ipHash,
        outcome,
      });

    const tokenRow = await this.tokensRepo.findByTokenHash(hmacToken(rawToken));
    if (
      tokenRow == null ||
      new Date(tokenRow.expires_at).getTime() < Date.now()
    ) {
      await audit('pass_confirm_invalid_token');
      return { success: false, reason: 'invalid_token' };
    }

    if (tokenRow.consumed_at != null) {
      await audit(
        tokenRow.user_id == null || tokenRow.user_id === userId
          ? 'pass_confirm_already_consumed'
          : 'pass_confirm_replay'
      );
      return { success: false, reason: 'already_claimed' };
    }

    const pass = await this.anonPassRepo.findById(tokenRow.anonymous_pass_id);
    if (pass == null) {
      await audit('pass_confirm_invalid_token');
      return { success: false, reason: 'invalid_token' };
    }

    if (pass.claimed_by_user_id != null) {
      await audit('pass_confirm_already_claimed');
      return { success: false, reason: 'already_claimed' };
    }

    if (pass.expires_at.getTime() <= Date.now()) {
      await audit('pass_confirm_pass_expired');
      return { success: false, reason: 'pass_expired' };
    }

    const grant = await this.db.transaction((trx) =>
      this.claimAndGrant(trx, pass, userId, tokenRow.id)
    );

    if (grant.outcome === 'not_claimed') {
      // claim() refuses a refunded pass in the same UPDATE; a row that is
      // still unclaimed afterwards was refused for that, not lost to a race.
      const current = await this.anonPassRepo.findById(pass.id);
      if (current != null && current.claimed_by_user_id == null) {
        await audit('pass_confirm_pass_expired');
        return { success: false, reason: 'pass_expired' };
      }
      await audit('pass_confirm_race');
      return { success: false, reason: 'already_claimed' };
    }

    if (grant.outcome === 'ended') {
      await audit('pass_confirm_pass_expired');
      return { success: false, reason: 'pass_expired' };
    }

    await audit('pass_confirm_success');
    return { success: true, passKind: pass.kind, expiresAt: grant.expiresAt };
  }

  private async claimAndGrant(
    trx: Knex.Transaction,
    pass: AnonymousPass,
    userId: number,
    tokenId: number
  ): Promise<ClaimAndGrantResult> {
    const claimed = await this.anonPassRepo.claim(pass.id, userId, trx);
    if (!claimed) {
      return { outcome: 'not_claimed' };
    }

    const grantExpiry = await this.resolveGrantExpiry(pass, trx);
    if (grantExpiry.getTime() <= Date.now()) {
      // The pass ended between the expiry check and activation — a refund
      // landed in between. Release the claim rather than grant nothing.
      await this.anonPassRepo.unclaim(pass.id, trx);
      return { outcome: 'ended' };
    }

    await this.userPassRepo.upsertWithAbsoluteExpiry(
      userId,
      pass.kind,
      grantExpiry,
      pass.payment_intent_id,
      trx
    );
    await this.tokensRepo.markConsumed(tokenId, trx);
    return { outcome: 'granted', expiresAt: grantExpiry };
  }

  private async resolveGrantExpiry(
    pass: AnonymousPass,
    trx: Knex.Transaction
  ): Promise<Date> {
    if (pass.activated_at != null || !isAnonymousPassKind(pass.kind)) {
      return pass.expires_at;
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + PASS_DURATION_MS[pass.kind]);
    const activated = await this.anonPassRepo.activate(
      pass.id,
      now,
      expiresAt,
      trx
    );
    return activated?.expires_at ?? expiresAt;
  }
}
