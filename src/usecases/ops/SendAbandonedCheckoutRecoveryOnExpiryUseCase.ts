import hashToken from '../../lib/misc/hashToken';
import { withServerMarker } from '../../lib/events/serverEventProps';
import type {
  CheckoutRecoveryDetails,
  IAbandonedCheckoutRecoveryRepository,
} from '../../data_layer/AbandonedCheckoutRecoveryRepository';
import type { IUserPassRepository } from '../../data_layer/UserPassRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';
import type { EventsSink } from '../../services/events/EventsSink';
import { normalizeEmail } from '../../lib/email/isValidEmailShape';
import { errorName } from '../../lib/log/errorName';
import {
  holdsOnlySemesterPasses,
  isInSemesterRenewalWindow,
} from '../../lib/passes/semesterRenewal';
import { resolvePurchaseBlock } from '../checkout/resolvePurchaseBlock';

const RECENT_SEND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const USER_ID_SHAPE = /^[1-9]\d*$/;

export type CheckoutRecoverySkipReason =
  | 'no_email'
  | 'opted_out'
  | 'already_paying'
  | 'active_pass'
  | 'recently_sent'
  | 'already_claimed'
  | 'suppressed';

export type CheckoutRecoveryOutcome =
  | { recovery: 'sent' }
  | { recovery: 'skipped'; skipReason: CheckoutRecoverySkipReason };

const skipped = (
  skipReason: CheckoutRecoverySkipReason
): CheckoutRecoveryOutcome => ({ recovery: 'skipped', skipReason });

export interface ActivePassHolderLookup {
  users: {
    getById(id: string): Promise<{ email: string } | null | undefined>;
  };
  passes: Pick<IUserPassRepository, 'findActive' | 'findActivePasses'>;
}

export class SendAbandonedCheckoutRecoveryOnExpiryUseCase {
  constructor(
    private readonly repository: IAbandonedCheckoutRecoveryRepository,
    private readonly emailService: IEmailService,
    private readonly eventsSink?: Pick<EventsSink, 'record'>,
    private readonly passHolders?: ActivePassHolderLookup
  ) {}

  private async isSignedInActivePassHolder(
    sessionId: string,
    email: string,
    sessionMetadata: Record<string, string> | null
  ): Promise<boolean> {
    if (this.passHolders == null || sessionMetadata == null) return false;
    const isPassCheckout = sessionMetadata.pass_kind != null;
    const buyerAuthenticated = sessionMetadata.pass_buyer_authenticated === '1';
    const userId = sessionMetadata.user_id;
    if (!isPassCheckout || !buyerAuthenticated) return false;
    if (userId == null || !USER_ID_SHAPE.test(userId)) return false;

    try {
      const user = await this.passHolders.users.getById(userId);
      const accountEmail = normalizeEmail(user?.email);
      if (accountEmail == null || accountEmail !== normalizeEmail(email)) {
        return false;
      }
      const owner = Number(userId);
      const now = new Date();
      const activePass = await this.passHolders.passes.findActive(owner, now);
      if (activePass == null) return false;
      const semesterRenewalOpen =
        isInSemesterRenewalWindow(
          activePass.kind,
          activePass.expires_at,
          now
        ) &&
        holdsOnlySemesterPasses(
          await this.passHolders.passes.findActivePasses(owner, now)
        );
      const purchaseKind =
        sessionMetadata.pass_kind === '120d' ? 'semester_pass' : 'pass';
      const purchaseBlock = resolvePurchaseBlock(purchaseKind, {
        lifetime: false,
        activeSubscription: false,
        unprovenSubscription: false,
        billedThroughApple: false,
        activePassKind: activePass.kind,
        activePassExpiresAt: activePass.expires_at,
        semesterRenewalOpen,
      });
      return purchaseBlock != null;
    } catch (error) {
      console.warn('checkout.session.expired.pass_holder_lookup_failed', {
        session_id_hash: hashToken(sessionId),
        error: errorName(error),
      });
      return false;
    }
  }

  async execute(
    sessionId: string,
    email: string | null,
    recovery: CheckoutRecoveryDetails | null = null,
    sessionMetadata: Record<string, string> | null = null
  ): Promise<CheckoutRecoveryOutcome> {
    if (email == null) {
      console.warn('checkout.session.expired.no_email', {
        session_id_hash: hashToken(sessionId),
      });
      return skipped('no_email');
    }

    console.info('checkout.session.expired.recovery_url', {
      present: recovery != null,
      session_id_hash: hashToken(sessionId),
    });

    const optedOut = await this.repository.isMarketingOptedOut(email);
    if (optedOut) {
      console.info('checkout.session.expired.opted_out', {
        session_id_hash: hashToken(sessionId),
      });
      return skipped('opted_out');
    }

    const alreadyPaying =
      await this.repository.hasLifetimeOrActiveSubscription(email);
    if (alreadyPaying) {
      console.info('checkout.session.expired.already_paying', {
        session_id_hash: hashToken(sessionId),
      });
      return skipped('already_paying');
    }

    const activePassHolder = await this.isSignedInActivePassHolder(
      sessionId,
      email,
      sessionMetadata
    );
    if (activePassHolder) {
      console.info('checkout.session.expired.active_pass', {
        session_id_hash: hashToken(sessionId),
      });
      return skipped('active_pass');
    }

    const cutoff = new Date(Date.now() - RECENT_SEND_WINDOW_MS);
    const recentlySent = await this.repository.hasSendSince(email, cutoff);
    if (recentlySent) {
      console.info('checkout.session.expired.recently_sent', {
        session_id_hash: hashToken(sessionId),
      });
      return skipped('recently_sent');
    }

    const token = crypto.randomUUID();
    const claimed = await this.repository.claimSession(
      sessionId,
      email,
      token,
      recovery
    );
    if (claimed) {
      const { suppressed } =
        await this.emailService.sendAbandonedCheckoutRecoveryEmail(
          email,
          token
        );
      if (suppressed) {
        await this.repository.releaseSession(sessionId);
        console.info('checkout.session.expired.suppressed', {
          session_id_hash: hashToken(sessionId),
        });
        return skipped('suppressed');
      }
      console.info('checkout.session.expired.recovery_sent', {
        session_id_hash: hashToken(sessionId),
      });
      this.eventsSink?.record({
        name: 'email_batch_sent',
        props: withServerMarker({ campaign: 'abandoned_checkout', count: 1 }),
      });
      return { recovery: 'sent' };
    }
    return skipped('already_claimed');
  }
}
