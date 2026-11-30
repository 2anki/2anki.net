import { emailHash } from '../../lib/emailHash';
import { withServerMarker } from '../../lib/events/serverEventProps';
import { buildGiftBalance } from '../../lib/claude/aiCredits/gift/giftBalance';
import {
  AI_GIFT_CREDITS_EXPIRE_BY,
  AI_GIFT_CREDITS_PER_CLAIM,
  AI_GIFT_RESERVED_CREDITS_PER_CALL,
} from '../../lib/claude/aiCredits/gift/giftTerms';
import {
  AI_GIFT_REMINDER_CAMPAIGN,
  type IAiGiftReminderRepository,
} from '../../data_layer/AiGiftReminderRepository';
import {
  JOB_LOCK_KEYS,
  type IJobLockRepository,
} from '../../data_layer/JobLockRepository';
import type {
  AiGiftReminderMailer,
  RenderedEmail,
} from '../../services/EmailService/EmailService';
import type { EventsSink } from '../../services/events/EventsSink';
import { providerRefusedBeforeAccepting } from '../../services/EmailService/sendMail';
import type { PayingAccountCheck } from './createPayingAccountCheck';

// The spend guard holds this much for each gift-paid call, sized near the
// most one call can cost, so a balance at or above it pays for a whole
// conversion. Less than that is not worth an email.
export const AI_GIFT_REMINDER_MIN_CREDITS = AI_GIFT_RESERVED_CREDITS_PER_CALL;

const MAX_FAILURES_IN_A_ROW = 3;

export type AiGiftReminderRefusal = 'gift_ended' | 'gift_off';

export interface SendAiGiftReminderResult {
  dryRun: boolean;
  count: number;
  failed: number;
  unconfirmed: number;
  notAttempted: number;
  suppressed: number;
  paying: number;
  alreadyRunning: boolean;
  refused: AiGiftReminderRefusal | null;
  preview: RenderedEmail | null;
}

interface Recipient {
  userId: number;
  email: string;
  credits: number;
  endsAt: Date;
}

interface Selection {
  recipients: Recipient[];
  suppressed: number;
  paying: number;
}

export interface SendAiGiftReminderDeps {
  reminders: IAiGiftReminderRepository;
  mailer: AiGiftReminderMailer;
  isEmailSuppressed: (email: string) => Promise<boolean>;
  isPayingAccount: PayingAccountCheck;
  giftSwitchOn: () => Promise<boolean>;
  lock: IJobLockRepository;
  events: Pick<EventsSink, 'record'>;
  now: () => Date;
}

const nothingSent = (dryRun: boolean): SendAiGiftReminderResult => ({
  dryRun,
  count: 0,
  failed: 0,
  unconfirmed: 0,
  notAttempted: 0,
  suppressed: 0,
  paying: 0,
  alreadyRunning: false,
  refused: null,
  preview: null,
});

// One email, once per account, to accounts with no plan still holding enough
// gift credits to use. A paying account spends the gift only after its plan's
// credits, so the email would mislead it. Run by hand from the ops page: a dry run counts and previews, a
// send refuses once the gift has ended or while its switch is off, since the
// credits could not be spent then.
export class SendAiGiftReminderUseCase {
  constructor(private readonly deps: SendAiGiftReminderDeps) {}

  private async refusal(now: Date): Promise<AiGiftReminderRefusal | null> {
    if (now.getTime() >= AI_GIFT_CREDITS_EXPIRE_BY.getTime()) {
      return 'gift_ended';
    }
    return (await this.deps.giftSwitchOn()) ? null : 'gift_off';
  }

  private async findRecipients(now: Date): Promise<Selection> {
    const selection: Selection = { recipients: [], suppressed: 0, paying: 0 };
    for (const candidate of await this.deps.reminders.findCandidates(now)) {
      const { credits } = buildGiftBalance(candidate.grant, candidate.spendUsd);
      if (credits < AI_GIFT_REMINDER_MIN_CREDITS) {
        continue;
      }
      const account = {
        userId: candidate.grant.userId,
        email: candidate.email,
        patreon: candidate.patreon,
      };
      if (await this.deps.isPayingAccount(account, now)) {
        selection.paying += 1;
        continue;
      }
      if (await this.deps.isEmailSuppressed(candidate.email)) {
        selection.suppressed += 1;
        continue;
      }
      selection.recipients.push({
        userId: candidate.grant.userId,
        email: candidate.email,
        credits,
        endsAt: candidate.grant.expiresAt,
      });
    }
    return selection;
  }

  // The claim goes in before the send, so a crash can only cost a reminder,
  // never repeat one. Only a send the provider refused outright gives the
  // claim back for a rerun; a failure that may have been delivered keeps it.
  private async sendAll(now: Date): Promise<SendAiGiftReminderResult> {
    const { recipients, suppressed, paying } = await this.findRecipients(now);
    const result = { ...nothingSent(false), suppressed, paying };
    let failuresInARow = 0;
    for (const [index, recipient] of recipients.entries()) {
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        result.notAttempted = recipients.length - index;
        break;
      }
      const token = crypto.randomUUID();
      if (!(await this.deps.reminders.claimReminder(recipient.userId, token))) {
        continue;
      }
      try {
        await this.deps.mailer.sendAiGiftReminderEmail(
          recipient.email,
          token,
          recipient.credits,
          recipient.endsAt
        );
        result.count += 1;
        failuresInARow = 0;
      } catch (error) {
        failuresInARow += 1;
        const refused = providerRefusedBeforeAccepting(error);
        if (refused) {
          result.failed += 1;
          await this.deps.reminders.releaseReminder(recipient.userId, token);
        } else {
          result.unconfirmed += 1;
        }
        console.error('[ai-gift-reminder] send failed', {
          email_hash: emailHash(recipient.email),
          error_name: (error as Error)?.name,
          claim_kept: !refused,
        });
      }
    }
    return result;
  }

  async execute(input: {
    dryRun: boolean;
    previewTo: string | null;
  }): Promise<SendAiGiftReminderResult> {
    const now = this.deps.now();
    const refused = await this.refusal(now);
    if (input.dryRun) {
      const { recipients, suppressed, paying } = await this.findRecipients(now);
      const preview =
        input.previewTo == null
          ? null
          : await this.deps.mailer.previewAiGiftReminderEmail(
              input.previewTo,
              AI_GIFT_CREDITS_PER_CLAIM,
              AI_GIFT_CREDITS_EXPIRE_BY
            );
      return {
        ...nothingSent(true),
        count: recipients.length,
        suppressed,
        paying,
        refused,
        preview,
      };
    }
    if (refused != null) {
      return { ...nothingSent(false), refused };
    }
    let result: SendAiGiftReminderResult = {
      ...nothingSent(false),
      alreadyRunning: true,
    };
    await this.deps.lock.runExclusively(
      JOB_LOCK_KEYS.aiGiftReminder,
      async () => {
        result = await this.sendAll(now);
      }
    );
    console.info(
      `[ai-gift-reminder] sent ${result.count}, failed ${result.failed}, unconfirmed ${result.unconfirmed}, not attempted ${result.notAttempted}, suppressed ${result.suppressed}, paying ${result.paying}`
    );
    if (!result.alreadyRunning) {
      this.deps.events.record({
        name: 'email_batch_sent',
        props: withServerMarker({
          campaign: AI_GIFT_REMINDER_CAMPAIGN,
          count: result.count,
        }),
      });
    }
    return result;
  }
}
