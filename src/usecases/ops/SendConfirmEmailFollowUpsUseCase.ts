import { emailHash } from '../../lib/emailHash';
import type { IMagicTokenRepository } from '../../data_layer/MagicTokenRepository';
import type { ISubscriptionRecoveryNotificationsRepository } from '../../data_layer/SubscriptionRecoveryNotificationsRepository';
import type { IUnprovenPlanAccountsRepository } from '../../data_layer/UnprovenPlanAccountsRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';
import {
  JOB_LOCK_KEYS,
  type IJobLockRepository,
} from '../../data_layer/JobLockRepository';
import { confirmEmailNoticeKey } from './SendConfirmEmailNoticesUseCase';

const MAX_FAILURES_IN_A_ROW = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

// A sign-in link normally lasts 15 minutes because the person asked for it a
// moment ago. This one arrives unasked, so it has to wait for them to read it.
export const FOLLOW_UP_LINK_VALID_FOR_MS = 7 * DAY_MS;

const EVER = new Date(0);

const followUpKey = (email: string): string =>
  emailHash(`confirm-email-follow-up:${email}`);

export interface SendConfirmEmailFollowUpsResult {
  count: number;
  failed: number;
  suppressed: number;
  alreadyRunning: boolean;
  dryRun: boolean;
}

export interface ConfirmEmailFollowUpDependencies {
  accounts: IUnprovenPlanAccountsRepository;
  sent: ISubscriptionRecoveryNotificationsRepository;
  emailService: Pick<IEmailService, 'sendConfirmEmailFollowUp'>;
  lockedOutAccountId: (email: string) => Promise<number | null>;
  signInLinks: Pick<IMagicTokenRepository, 'create' | 'markUsed'>;
  lock: IJobLockRepository;
  newToken: () => string;
  now: () => Date;
}

interface Recipient {
  email: string;
  accountId: number;
}

const nothingSent = (dryRun: boolean): SendConfirmEmailFollowUpsResult => ({
  count: 0,
  failed: 0,
  suppressed: 0,
  alreadyRunning: false,
  dryRun,
});

export class SendConfirmEmailFollowUpsUseCase {
  constructor(private readonly deps: ConfirmEmailFollowUpDependencies) {}

  private async findRecipients(): Promise<Recipient[]> {
    const { accounts, sent, lockedOutAccountId } = this.deps;
    const recipients: Recipient[] = [];
    for (const email of await accounts.findCandidateEmails()) {
      const gotFirstNotice = await sent.wasNotifiedSince(
        confirmEmailNoticeKey(email),
        EVER
      );
      const gotFollowUp = await sent.wasNotifiedSince(followUpKey(email), EVER);
      if (!gotFirstNotice || gotFollowUp) {
        continue;
      }
      const accountId = await lockedOutAccountId(email);
      if (accountId != null) {
        recipients.push({ email, accountId });
      }
    }
    return recipients;
  }

  // The claim goes in before the send, so a crash can only cost an email, never
  // repeat one. A send that did not happen gives the claim back and spends the
  // link, so no unsent sign-in link stays valid. The owner is read again once
  // the link exists: an email change before that point cancels no link, so a
  // link for an account that has left this address must not go out.
  private async sendOne(recipient: Recipient, key: string): Promise<boolean> {
    const { signInLinks, emailService, newToken, now, lockedOutAccountId } =
      this.deps;
    const token = newToken();
    try {
      await signInLinks.create(
        token,
        recipient.accountId,
        'login',
        new Date(now().getTime() + FOLLOW_UP_LINK_VALID_FOR_MS)
      );
      const stillOwner =
        (await lockedOutAccountId(recipient.email)) === recipient.accountId;
      const delivered =
        stillOwner &&
        (await emailService.sendConfirmEmailFollowUp(recipient.email, token));
      if (!delivered) {
        await this.giveBack(token, key);
      }
      return delivered;
    } catch (error) {
      await this.giveBack(token, key);
      throw error;
    }
  }

  private async giveBack(token: string, key: string): Promise<void> {
    try {
      await this.deps.signInLinks.markUsed(token);
    } finally {
      await this.deps.sent.forgetNotified(key);
    }
  }

  private async sendAll(): Promise<SendConfirmEmailFollowUpsResult> {
    const result = nothingSent(false);
    let failuresInARow = 0;
    for (const recipient of await this.findRecipients()) {
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        break;
      }
      const key = followUpKey(recipient.email);
      await this.deps.sent.recordNotified(key);
      try {
        if (await this.sendOne(recipient, key)) {
          result.count += 1;
        } else {
          result.suppressed += 1;
        }
        failuresInARow = 0;
      } catch (error) {
        failuresInARow += 1;
        result.failed += 1;
        console.error('[ops] confirm email follow-up failed', {
          email_hash: emailHash(recipient.email),
          error_name: (error as Error)?.name,
        });
      }
    }
    console.info('[ops] confirm email follow-up run', result);
    return result;
  }

  async execute(dryRun: boolean): Promise<SendConfirmEmailFollowUpsResult> {
    if (dryRun) {
      const recipients = await this.findRecipients();
      return { ...nothingSent(true), count: recipients.length };
    }
    let result = { ...nothingSent(false), alreadyRunning: true };
    await this.deps.lock.runExclusively(
      JOB_LOCK_KEYS.confirmEmailFollowUps,
      async () => {
        result = await this.sendAll();
      }
    );
    return result;
  }
}
