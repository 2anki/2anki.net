import sgMail from '@sendgrid/mail';
import * as fs from 'fs';
import * as path from 'path';
import type { Knex } from 'knex';

import {
  ABANDONED_CHECKOUT_RECOVERY_TEMPLATE,
  AI_GIFT_REMINDER_TEMPLATE,
  CONVERT_LINK_TEMPLATE,
  CONVERT_TEMPLATE,
  DEFAULT_SENDER,
  EMAIL_CATEGORIES,
  INACTIVITY_WARNING_TEMPLATE,
  MAGIC_LINK_TEMPLATE,
  NOTION_RECONNECT_TEMPLATE,
  PASS_ENDING_TEMPLATE,
  SEMESTER_RENEWAL_TEMPLATE,
  RE_ENGAGEMENT_TEMPLATE,
  SUBSCRIPTION_CANCELLED_TEMPLATE,
  SUBSCRIPTION_CANCELLATIONS_LOG_PATH,
  SUBSCRIPTION_CLAIM_CONFIRMATION_TEMPLATE,
  CONTACT_CONFIRMATION_TEMPLATE,
  PASS_CLAIM_CONFIRMATION_TEMPLATE,
  ANONYMOUS_PASS_CLAIM_TEMPLATE,
  CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE,
  CONFIRM_EMAIL_NOTICE_TEMPLATE,
  SUBSCRIPTION_RECOVERY_TEMPLATE,
  SUBSCRIPTION_SCHEDULED_CANCELLATION_TEMPLATE,
  SUBSCRIPTION_RESUMING_SOON_TEMPLATE,
  EMAIL_CHANGE_CONFIRMATION_TEMPLATE,
  EMAIL_CHANGE_NOTIFICATION_TEMPLATE,
} from './constants';
import { isValidDeckName, addDeckNameSuffix } from '../../lib/anki/format';
import { attachmentDeckName, cleanDeckName } from './cleanDeckName';
import { escapeHtml } from '../../lib/notion-render/escape';
import {
  OLD_UPLOAD_CLEANUP_HOUR_UTC,
  SUPPORT_CC_ADDRESS,
  SUPPORT_EMAIL_ADDRESS,
} from '../../lib/constants';
import { emailHash } from '../../lib/emailHash';
import { getDatabase } from '../../data_layer';
import { sendWithRetry } from './sendWithRetry';
import { sendMail } from './sendMail';
import { htmlToPlainText } from './htmlToPlainText';
import SuppressionEventsRepository from '../../data_layer/SuppressionEventsRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import EmailOptOutRepository from '../../data_layer/EmailOptOutRepository';
import {
  DeckReadyStrings,
  getEmailStrings,
  type PassEndingStrings,
  type SubscriptionResumingSoonStrings,
} from './i18n';

type EmailResponse = { didSend: boolean; error?: Error };

export type MagicLinkSendResult = { suppressed: boolean };

export type CampaignSendResult = { suppressed: boolean };

export interface ResumePrice {
  amount: string;
  interval: 'month' | 'year';
}

export type OpsAlertKind =
  | 'metric-tripwire'
  | 'conversion-stall'
  | 'conversion-long-task'
  | 'stripe-access'
  | 'weekly-ops';

export interface LowRatingFeedbackEmailParams {
  rating: number;
  comment: string | null;
  page: string;
  replyTo: string;
  // The address typed into the rating form is the signed-in account's email.
  matchesAccount: boolean;
  // That account's email has been confirmed (users.email_verified).
  accountEmailVerified: boolean;
  userId: string | null;
  latestJobId: number | null;
  latestJobStatus: string | null;
  latestUploadId: number | null;
  latestUploadAt: Date | null;
  plan: string | null;
}

export interface IEmailService {
  sendConversionEmail(
    email: string,
    filename: string,
    contents: Buffer,
    cardCount?: number
  ): Promise<[ClientResponse, {}] | null> | void;
  sendConversionLinkEmail(
    email: string,
    filename: string,
    link: string,
    cardCount?: number
  ): Promise<void>;
  sendContactEmail(
    name: string,
    email: string,
    message: string,
    attachments: Express.Multer.File[]
  ): Promise<EmailResponse>;
  sendSubscriptionCancelledEmail(
    email: string,
    name: string,
    subscriptionId: string
  ): Promise<void>;
  sendSubscriptionScheduledCancellationEmail(
    email: string,
    name: string,
    cancelDate: Date
  ): Promise<void>;
  sendSubscriptionResumingSoonEmail(
    email: string,
    resumeDate: Date,
    price: ResumePrice | null
  ): Promise<void>;
  sendMagicLinkEmail(
    email: string,
    token: string,
    purpose: 'login' | 'password_reset',
    redirect?: string
  ): Promise<MagicLinkSendResult>;
  sendReEngagementEmail(
    to: string,
    name: string,
    token: string
  ): Promise<CampaignSendResult>;
  sendInactivityWarningEmail(
    to: string,
    token: string,
    deletesOn: Date,
    lastConversion?: { deckName: string } | null
  ): Promise<CampaignSendResult>;
  sendAbandonedCheckoutRecoveryEmail(
    to: string,
    token: string
  ): Promise<CampaignSendResult>;
  sendPassEndingEmail(
    to: string,
    token: string,
    passLabel: string
  ): Promise<void>;
  sendSemesterPassEndingEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void>;
  sendSemesterRenewalEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void>;
  sendParserCanaryAlert(to: string, summary: string): Promise<void>;
  sendAiSpendAlertEmail(
    to: string,
    subject: string,
    body: string
  ): Promise<void>;
  sendOpsAlertEmail(
    kind: OpsAlertKind,
    to: string,
    subject: string,
    body: string
  ): Promise<void>;
  sendNotionReconnectEmail(email: string): Promise<void>;
  sendSubscriptionClaimConfirmation(
    to: string,
    claimUrl: string
  ): Promise<void>;
  sendPassClaimConfirmation(
    to: string,
    claimUrl: string,
    passKindLabel: string
  ): Promise<void>;
  sendAnonymousPassClaimEmail(
    to: string,
    claimUrl: string,
    passKindLabel: string
  ): Promise<void>;
  sendContactConfirmationEmail(to: string): Promise<void>;
  sendSubscriptionRecoveryEmail(to: string, paidEmail: string): Promise<void>;
  sendConfirmEmailNotice(to: string): Promise<boolean>;
  sendConfirmEmailFollowUp(to: string, signInToken: string): Promise<boolean>;
  isRecipientSuppressed(email: string): Promise<boolean>;
  sendEmailChangeConfirmationEmail(
    newEmail: string,
    confirmUrl: string
  ): Promise<void>;
  sendEmailChangeNotificationEmail(
    oldEmail: string,
    newEmail: string
  ): Promise<void>;
  sendLowRatingFeedbackEmail(
    params: LowRatingFeedbackEmailParams
  ): Promise<void>;
}

const RE_ENGAGEMENT_VIDEO_URL = 'https://www.youtube.com/watch?v=UnTo_fN1jpc';

export const CONFIRM_EMAIL_NOTICE_SUBJECT =
  'Your 2anki plan needs one quick step';

export const CONFIRM_EMAIL_FOLLOW_UP_SUBJECT = 'Sign in to use your 2anki plan';

export const SUBSCRIPTION_RECOVERY_SUBJECT =
  "Your 2anki payment isn't linked to an account yet";

type ClientResponse = Awaited<ReturnType<typeof sgMail.send>>[0];
type SgMessage = Exclude<Parameters<typeof sgMail.send>[0], unknown[]>;
type IsEmailSuppressed = (email: string) => Promise<boolean>;
type IsCampaignOptedOut = (email: string) => Promise<boolean>;
type GetRecipientLanguage = (email: string) => Promise<string | null>;

const THIN_SPACE = ' ';

function resumingSoonBody(
  copy: SubscriptionResumingSoonStrings,
  price: ResumePrice | null
): string {
  if (price == null) {
    return copy.bodyAtRegularPrice;
  }
  return price.interval === 'year' ? copy.bodyPerYear : copy.bodyPerMonth;
}

function formatCardCount(count: number, strings: DeckReadyStrings): string {
  const label = count === 1 ? strings.cardSingular : strings.cardPlural;
  const grouped =
    count >= 10000
      ? String(count).replace(/\B(?=(\d{3})+(?!\d))/g, THIN_SPACE)
      : String(count);
  return `${grouped} ${label}`;
}

function deckReadySuffix(
  cardCount: number | undefined,
  strings: DeckReadyStrings
): string {
  return cardCount == null ? '' : `, ${formatCardCount(cardCount, strings)}`;
}

function deckReadyNaming(
  filename: string,
  strings: DeckReadyStrings
): { deckName: string; subject: string } {
  const cleaned = cleanDeckName(filename);
  if (cleaned == null) {
    return { deckName: strings.untitledDeck, subject: strings.subjectUntitled };
  }
  return {
    deckName: cleaned,
    subject: strings.subject.replace('{{filename}}', () => cleaned),
  };
}

function formatUploadCleanupTime(): string {
  const hour = String(OLD_UPLOAD_CLEANUP_HOUR_UTC).padStart(2, '0');
  return `${hour}:00 UTC`;
}

function renderDeckReadyMarkup(
  template: string,
  deckName: string,
  cardCount: number | undefined,
  strings: DeckReadyStrings,
  linkPlaceholders: [string, string][] = []
): string {
  const values = new Map<string, string>([
    ['heading', strings.heading],
    ['bodyAttached', strings.bodyAttached],
    ['bodyTrouble', strings.bodyTrouble],
    ['disclaimerPrefix', strings.disclaimerPrefix],
    ['disclaimerSuffix', strings.disclaimerSuffix],
    ['cardCountSuffix', deckReadySuffix(cardCount, strings)],
    ...linkPlaceholders,
    ['deckName', escapeHtml(deckName)],
  ]);
  return template.replace(
    /\{\{(\w+)\}\}/g,
    (placeholder, name) => values.get(name) ?? placeholder
  );
}

function deckReadyText(
  deckName: string,
  cardCount: number | undefined,
  strings: DeckReadyStrings
): string {
  return `${strings.textReadyPrefix}${deckName}${deckReadySuffix(cardCount, strings)}`;
}

function formatPassEndInUtc(date: Date, language: string | null): string {
  const dateAndTime = new Intl.DateTimeFormat(
    language === 'de' ? 'de-DE' : 'en-GB',
    {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }
  ).format(date);
  return `${dateAndTime} UTC`;
}

function formatDayInUtc(date: Date, language: string | null): string {
  return new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(date);
}

function formatDateInUtc(date: Date, language: string | null): string {
  return new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface AiGiftReminderInput {
  language: string | null;
  token: string;
  credits: number;
  endsAt: Date;
}

export interface AiGiftReminderMailer {
  previewAiGiftReminderEmail(
    to: string,
    credits: number,
    endsAt: Date
  ): Promise<RenderedEmail>;
  sendAiGiftReminderEmail(
    to: string,
    token: string,
    credits: number,
    endsAt: Date
  ): Promise<void>;
}

export function renderAiGiftReminderEmail(
  input: AiGiftReminderInput
): RenderedEmail {
  const strings = getEmailStrings(input.language);
  const copy = strings.aiGiftReminder;
  const endDay = formatDayInUtc(input.endsAt, input.language);
  const endDate = formatPassEndInUtc(input.endsAt, input.language);
  const fill = (line: string) =>
    line
      .replaceAll('{{credits}}', String(input.credits))
      .replaceAll('{{endDay}}', endDay)
      .replaceAll('{{endDate}}', endDate);
  const domain = process.env.DOMAIN ?? 'https://2anki.net';
  const token = encodeURIComponent(input.token);
  const ctaUrl = `${domain}/r/email?t=${token}&c=ai_gift_reminder&to=/upload`;
  const unsubscribeUrl = `${domain}/unsubscribe?uid=${token}`;
  const html = AI_GIFT_REMINDER_TEMPLATE.replace(
    '{{lang}}',
    input.language === 'de' ? 'de' : 'en'
  )
    .replace('{{title}}', escapeHtml(fill(copy.title)))
    .replace('{{intro}}', escapeHtml(fill(copy.intro)))
    .replace('{{whatFor}}', escapeHtml(copy.whatFor))
    .replace('{{cta}}', escapeHtml(copy.cta))
    .replace('{{replyLine}}', escapeHtml(copy.replyLine))
    .replace('{{signoff}}', escapeHtml(copy.signoff))
    .replace(
      '{{unsubscribe}}',
      escapeHtml(strings.commercialShared.unsubscribe)
    )
    .replace('{{ctaUrl}}', ctaUrl)
    .replace('{{unsubscribeUrl}}', unsubscribeUrl);
  const text = [
    fill(copy.intro),
    copy.whatFor,
    `${copy.cta}: ${ctaUrl}`,
    copy.replyLine,
    copy.signoff,
    `${strings.commercialShared.unsubscribe}: ${unsubscribeUrl}`,
  ].join('\n\n');
  return { subject: fill(copy.subject), text, html };
}

function oneClickUnsubscribeHeaders(
  unsubscribeUrl: string
): Record<string, string> {
  return {
    'List-Unsubscribe': `<${unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

function firstRecipient(to: SgMessage['to']): string | null {
  if (typeof to === 'string') {
    return to;
  }
  if (Array.isArray(to)) {
    const first = to[0];
    return typeof first === 'string' ? first : (first?.email ?? null);
  }
  return to?.email ?? null;
}

const SUPPORT_NOTIFICATION_TRACKING = {
  openTracking: { enable: false },
};

export class EmailService implements IEmailService, AiGiftReminderMailer {
  constructor(
    apiKey: string,
    readonly defaultSender: string,
    private readonly isEmailSuppressed: IsEmailSuppressed = async () => false,
    private readonly getRecipientLanguage: GetRecipientLanguage = async () =>
      null,
    private readonly isCampaignOptedOut: IsCampaignOptedOut = async () => false
  ) {
    sgMail.setApiKey(apiKey);
  }

  private async optedOutOfCampaigns(
    recipient: string,
    category: string
  ): Promise<boolean> {
    let optedOut = false;
    try {
      optedOut = await this.isCampaignOptedOut(recipient);
    } catch {
      console.error('[email] opt-out lookup failed, sending anyway', {
        recipient_hash: emailHash(recipient),
      });
    }
    if (optedOut) {
      console.info('email.send.opted_out', {
        recipient_hash: emailHash(recipient),
        category,
      });
    }
    return optedOut;
  }

  private async resolveLanguage(email: string): Promise<string | null> {
    try {
      return await this.getRecipientLanguage(email);
    } catch {
      return null;
    }
  }

  async isRecipientSuppressed(recipient: string): Promise<boolean> {
    try {
      return await this.isEmailSuppressed(recipient);
    } catch {
      console.error('[email] suppression lookup failed, sending anyway', {
        recipient_hash: emailHash(recipient),
      });
      return false;
    }
  }

  private async deliver(
    msg: SgMessage,
    category: string
  ): Promise<[ClientResponse, {}] | null> {
    const recipient = firstRecipient(msg.to);
    if (recipient != null) {
      const suppressed = await this.isRecipientSuppressed(recipient);
      if (suppressed) {
        console.info('email.send.suppressed', {
          recipient_hash: emailHash(recipient),
          category,
        });
        return null;
      }
    }
    msg.categories = [category];
    return sendMail(msg);
  }

  async sendConversionEmail(
    email: string,
    filename: string,
    contents: Buffer,
    cardCount?: number
  ): Promise<[ClientResponse, {}] | null> {
    const strings = getEmailStrings(
      await this.resolveLanguage(email)
    ).deckReady;
    const { deckName, subject } = deckReadyNaming(filename, strings);
    const markup = renderDeckReadyMarkup(
      CONVERT_TEMPLATE,
      deckName,
      cardCount,
      strings
    );

    const attachedName = attachmentDeckName(filename) ?? strings.untitledDeck;
    const attachedFilename = isValidDeckName(attachedName)
      ? attachedName
      : addDeckNameSuffix(attachedName);
    const msg = {
      to: email,
      from: DEFAULT_SENDER,
      subject,
      text: `${deckReadyText(deckName, cardCount, strings)}${strings.textAttached}`,
      html: markup,
      replyTo: 'support@2anki.net',
      attachments: [
        {
          content: contents.toString('base64'),
          filename: attachedFilename,
          type: 'application/apkg',
          disposition: 'attachment',
        },
      ],
    };

    return this.deliver(msg, EMAIL_CATEGORIES.deckReady);
  }

  async sendConversionLinkEmail(
    email: string,
    filename: string,
    link: string,
    cardCount?: number
  ) {
    const language = await this.resolveLanguage(email);
    const strings = getEmailStrings(language).deckReady;
    const { deckName, subject } = deckReadyNaming(filename, strings);
    const linkAvailability = strings.linkAvailability.replace(
      '{{cleanupTime}}',
      formatUploadCleanupTime
    );
    const markup = renderDeckReadyMarkup(
      CONVERT_LINK_TEMPLATE,
      deckName,
      cardCount,
      strings,
      [
        ['lang', language === 'de' ? 'de' : 'en'],
        ['bodyLink', strings.bodyLink],
        ['linkAvailability', linkAvailability],
        ['cta', strings.cta],
        ['link', link],
      ]
    );
    const msg = {
      to: email,
      from: DEFAULT_SENDER,
      subject,
      text: `${deckReadyText(deckName, cardCount, strings)}${strings.textLinkPrefix}${link}\n\n${linkAvailability}`,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    await this.deliver(msg, EMAIL_CATEGORIES.deckReadyLink);
  }

  async sendContactEmail(
    name: string,
    email: string,
    message: string,
    attachments: Express.Multer.File[]
  ): Promise<EmailResponse> {
    const msg = {
      to: SUPPORT_EMAIL_ADDRESS,
      cc: SUPPORT_CC_ADDRESS,
      from: DEFAULT_SENDER,
      replyTo: email,
      subject: `Contact form submission on behalf of ${
        name ?? 'Anon'
      } <${email}>`,
      text: `Message: ${message}\n\n`,
      categories: [EMAIL_CATEGORIES.contactForm],
      trackingSettings: SUPPORT_NOTIFICATION_TRACKING,
      attachments: attachments.map((file) => ({
        content: file.buffer.toString('base64'),
        filename: file.originalname,
        type: file.mimetype,
        disposition: 'attachment',
      })),
    };
    try {
      await sendWithRetry(() => sendMail(msg));
      return { didSend: true };
    } catch (e) {
      console.error('Error sending email', e);
      return { didSend: false, error: e as Error };
    }
  }

  async sendMagicLinkEmail(
    email: string,
    token: string,
    purpose: 'login' | 'password_reset',
    redirect?: string
  ): Promise<MagicLinkSendResult> {
    const isLogin = purpose === 'login';
    const redirectSuffix =
      isLogin && redirect != null
        ? `&redirect=${encodeURIComponent(redirect)}`
        : '';
    const link = `${process.env.DOMAIN ?? 'https://2anki.net'}/auth/magic?token=${token}${redirectSuffix}`;
    const strings = getEmailStrings(await this.resolveLanguage(email));
    const variant = isLogin ? strings.magicLinkLogin : strings.magicLinkReset;
    const shared = strings.magicLinkShared;

    const markup = MAGIC_LINK_TEMPLATE.replace('{{title}}', variant.heading)
      .replace('{{heading}}', variant.heading)
      .replace('{{description}}', variant.description)
      .replace('{{link}}', link)
      .replace('{{buttonText}}', variant.cta)
      .replace('{{expiry}}', shared.expiry)
      .replace('{{disclaimer}}', shared.disclaimer);

    const plainText = variant.text.replace('{{link}}', link);

    const msg = {
      to: email,
      from: this.defaultSender,
      subject: variant.subject,
      text: plainText,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    const category = isLogin
      ? EMAIL_CATEGORIES.magicLinkLogin
      : EMAIL_CATEGORIES.magicLinkPasswordReset;
    try {
      const result = await this.deliver(msg, category);
      return { suppressed: result == null };
    } catch (error) {
      console.error('Failed to send magic link email:', error);
      throw error;
    }
  }

  async sendReEngagementEmail(
    to: string,
    name: string,
    token: string
  ): Promise<CampaignSendResult> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const ctaUrl = `${domain}/r/email?t=${encodeURIComponent(token)}&c=reengagement&to=/upload`;
    const unsubscribeUrl = `${domain}/unsubscribe?uid=${token}`;
    if (await this.optedOutOfCampaigns(to, EMAIL_CATEGORIES.reEngagement)) {
      return { suppressed: true };
    }
    const strings = getEmailStrings(await this.resolveLanguage(to));
    const copy = strings.reEngagement;
    const greetingName = cleanDeckName(name) ?? copy.namelessRecipient;
    const markup = RE_ENGAGEMENT_TEMPLATE.replace('{{title}}', copy.title)
      .replace('{{heading}}', copy.heading)
      .replace('{{body}}', copy.body)
      .replace('{{videoCaption}}', copy.videoCaption)
      .replace('{{bodyPaste}}', copy.bodyPaste)
      .replace('{{bodyReply}}', copy.bodyReply)
      .replace('{{cta}}', copy.cta)
      .replace('{{unsubscribe}}', strings.commercialShared.unsubscribe)
      .replaceAll('{{ctaUrl}}', ctaUrl)
      .replaceAll('{{videoUrl}}', () => RE_ENGAGEMENT_VIDEO_URL)
      .replaceAll('{{unsubscribeUrl}}', unsubscribeUrl)
      .replaceAll('{{name}}', () => escapeHtml(greetingName));

    const msg = {
      to,
      headers: oneClickUnsubscribeHeaders(unsubscribeUrl),
      from: this.defaultSender,
      subject: copy.subject,
      text: [
        copy.text
          .replaceAll('{{ctaUrl}}', () => ctaUrl)
          .replaceAll(
            '{{videoLine}}',
            () => `${copy.videoCaption}: ${RE_ENGAGEMENT_VIDEO_URL}`
          )
          .replaceAll('{{name}}', () => greetingName),
        `${strings.commercialShared.unsubscribe}: ${unsubscribeUrl}`,
      ].join('\n\n'),
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      const delivered = await this.deliver(msg, EMAIL_CATEGORIES.reEngagement);
      return { suppressed: delivered == null };
    } catch (error) {
      console.error('Failed to send re-engagement email:', error);
      throw error;
    }
  }

  async sendInactivityWarningEmail(
    to: string,
    token: string,
    deletesOn: Date,
    lastConversion?: { deckName: string } | null
  ): Promise<CampaignSendResult> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const language = await this.resolveLanguage(to);
    const strings = getEmailStrings(language);
    const copy = strings.inactivityWarning;
    const deletionDay = formatDateInUtc(deletesOn, language);

    const hasConversion = lastConversion != null;
    const opening = hasConversion
      ? copy.bodyWithConversion
      : copy.bodyNoConversion;
    const bodyText = opening
      .replace('{{date}}', () => deletionDay)
      .replace('{{deckName}}', () =>
        escapeHtml(
          cleanDeckName(lastConversion?.deckName) ??
            strings.deckReady.untitledDeck
        )
      );
    const subject = copy.subject.replace('{{date}}', () => deletionDay);
    const followUp = hasConversion
      ? copy.followUpWithConversion
      : copy.followUpNoConversion;

    const ctaUrl = `${domain}/r/email?t=${encodeURIComponent(token)}&c=inactivity&to=/login`;

    const markup = INACTIVITY_WARNING_TEMPLATE.replace('{{lang}}', () =>
      language === 'de' ? 'de' : 'en'
    )
      .replace('{{title}}', () => subject)
      .replace('{{cta}}', () => copy.cta)
      .replace('{{followUp}}', () => followUp)
      .replace('{{signoff}}', () => copy.signoff)
      .replace('{{ctaUrl}}', () => ctaUrl)
      .replace('{{bodyText}}', () => bodyText);

    const text = htmlToPlainText(markup);

    const msg = {
      to,
      from: this.defaultSender,
      subject,
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      const delivered = await this.deliver(
        msg,
        EMAIL_CATEGORIES.inactivityWarning
      );
      return { suppressed: delivered == null };
    } catch (error) {
      console.error(
        `Failed to send inactivity warning to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendAbandonedCheckoutRecoveryEmail(
    to: string,
    token: string
  ): Promise<CampaignSendResult> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const link = `${domain}/checkout/resume?token=${encodeURIComponent(token)}`;
    const unsubscribeUrl = `${domain}/unsubscribe?uid=${token}`;
    if (
      await this.optedOutOfCampaigns(
        to,
        EMAIL_CATEGORIES.abandonedCheckoutRecovery
      )
    ) {
      return { suppressed: true };
    }
    const strings = getEmailStrings(await this.resolveLanguage(to));
    const copy = strings.abandonedCheckout;
    const markup = ABANDONED_CHECKOUT_RECOVERY_TEMPLATE.replace(
      '{{title}}',
      copy.title
    )
      .replace('{{bodyStarted}}', copy.bodyStarted)
      .replace('{{bodySnag}}', copy.bodySnag)
      .replace('{{cta}}', copy.cta)
      .replace('{{signoff}}', copy.signoff)
      .replace('{{unsubscribe}}', strings.commercialShared.unsubscribe)
      .replace('{{link}}', () => link)
      .replace('{{unsubscribeUrl}}', unsubscribeUrl);
    const text = htmlToPlainText(markup);
    const msg = {
      to,
      headers: oneClickUnsubscribeHeaders(unsubscribeUrl),
      from: this.defaultSender,
      subject: copy.subject,
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      const delivered = await this.deliver(
        msg,
        EMAIL_CATEGORIES.abandonedCheckoutRecovery
      );
      return { suppressed: delivered == null };
    } catch (error) {
      console.error(
        `Failed to send abandoned-checkout recovery to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendPassEndingEmail(
    to: string,
    token: string,
    passLabel: string
  ): Promise<void> {
    const strings = getEmailStrings(await this.resolveLanguage(to));
    await this.sendPassEndingMessage(to, token, {
      copy: strings.passEnding,
      unsubscribe: strings.commercialShared.unsubscribe,
      destination: '/pricing',
      placeholder: '{{passLabel}}',
      value: passLabel,
    });
  }

  async sendSemesterPassEndingEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void> {
    const language = await this.resolveLanguage(to);
    const strings = getEmailStrings(language);
    await this.sendPassEndingMessage(to, token, {
      copy: strings.semesterPassEnding,
      unsubscribe: strings.commercialShared.unsubscribe,
      destination: '/account',
      placeholder: '{{endDate}}',
      value: formatPassEndInUtc(expiresAt, language),
    });
  }

  private async sendPassEndingMessage(
    to: string,
    token: string,
    content: {
      copy: PassEndingStrings;
      unsubscribe: string;
      destination: '/pricing' | '/account';
      placeholder: '{{passLabel}}' | '{{endDate}}';
      value: string;
    }
  ): Promise<void> {
    const { copy, placeholder, value } = content;
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const ctaUrl = `${domain}/r/email?t=${encodeURIComponent(token)}&c=pass_ending&to=${content.destination}`;
    const unsubscribeUrl = `${domain}/unsubscribe?uid=${token}`;
    if (await this.optedOutOfCampaigns(to, EMAIL_CATEGORIES.passEnding)) {
      return;
    }
    const markup = PASS_ENDING_TEMPLATE.replace('{{title}}', copy.title)
      .replace('{{intro}}', copy.intro)
      .replace('{{withoutPlanHeading}}', copy.withoutPlanHeading)
      .replace('{{withoutPlan1}}', copy.withoutPlan1)
      .replace('{{withoutPlan2}}', copy.withoutPlan2)
      .replace('{{withoutPlan3}}', copy.withoutPlan3)
      .replace('{{withPlanHeading}}', copy.withPlanHeading)
      .replace('{{withPlan1}}', copy.withPlan1)
      .replace('{{withPlan2}}', copy.withPlan2)
      .replace('{{withPlan3}}', copy.withPlan3)
      .replace('{{ctaIntro}}', copy.ctaIntro)
      .replace('{{cta}}', copy.cta)
      .replace('{{otherPasses}}', copy.otherPasses)
      .replace('{{replyLine}}', copy.replyLine)
      .replace('{{signoff}}', copy.signoff)
      .replace('{{unsubscribe}}', content.unsubscribe)
      .replace('{{ctaUrl}}', ctaUrl)
      .replace('{{unsubscribeUrl}}', unsubscribeUrl)
      .replaceAll(placeholder, escapeHtml(value));
    const text = htmlToPlainText(markup);
    const msg = {
      to,
      headers: oneClickUnsubscribeHeaders(unsubscribeUrl),
      from: this.defaultSender,
      subject: copy.subject.replaceAll(placeholder, value),
      text,
      html: markup,
      replyTo: 'support@2anki.net',
      categories: [EMAIL_CATEGORIES.passEnding],
    };
    try {
      await sendMail(msg);
    } catch (error) {
      console.error(
        `Failed to send pass ending email to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async previewAiGiftReminderEmail(
    to: string,
    credits: number,
    endsAt: Date
  ): Promise<RenderedEmail> {
    return renderAiGiftReminderEmail({
      language: await this.resolveLanguage(to),
      token: 'preview',
      credits,
      endsAt,
    });
  }

  async sendAiGiftReminderEmail(
    to: string,
    token: string,
    credits: number,
    endsAt: Date
  ): Promise<void> {
    if (await this.optedOutOfCampaigns(to, EMAIL_CATEGORIES.aiGiftReminder)) {
      return;
    }
    const rendered = renderAiGiftReminderEmail({
      language: await this.resolveLanguage(to),
      token,
      credits,
      endsAt,
    });
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const unsubscribeUrl = `${domain}/unsubscribe?uid=${encodeURIComponent(token)}`;
    try {
      await sendMail({
        to,
        headers: oneClickUnsubscribeHeaders(unsubscribeUrl),
        from: this.defaultSender,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        replyTo: 'support@2anki.net',
        categories: [EMAIL_CATEGORIES.aiGiftReminder],
      });
    } catch (error) {
      console.error(
        `Failed to send AI gift reminder to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendSemesterRenewalEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const ctaUrl = `${domain}/r/email?t=${encodeURIComponent(token)}&c=pass_renewal&to=/account`;
    const unsubscribeUrl = `${domain}/unsubscribe?uid=${token}`;
    if (await this.optedOutOfCampaigns(to, EMAIL_CATEGORIES.semesterRenewal)) {
      return;
    }
    const language = await this.resolveLanguage(to);
    const strings = getEmailStrings(language);
    const copy = strings.semesterRenewal;
    const endDate = formatPassEndInUtc(expiresAt, language);
    const markup = SEMESTER_RENEWAL_TEMPLATE.replace('{{title}}', copy.title)
      .replace('{{intro}}', copy.intro)
      .replace('{{renewBody}}', copy.renewBody)
      .replace('{{oneTime}}', copy.oneTime)
      .replace('{{cta}}', copy.cta)
      .replace('{{ctaNote}}', copy.ctaNote)
      .replace('{{replyLine}}', copy.replyLine)
      .replace('{{signoff}}', copy.signoff)
      .replace('{{unsubscribe}}', strings.commercialShared.unsubscribe)
      .replace('{{ctaUrl}}', ctaUrl)
      .replace('{{unsubscribeUrl}}', unsubscribeUrl)
      .replaceAll('{{endDate}}', escapeHtml(endDate));
    const text = htmlToPlainText(markup);
    const msg = {
      to,
      headers: oneClickUnsubscribeHeaders(unsubscribeUrl),
      from: this.defaultSender,
      subject: copy.subject.replaceAll('{{endDate}}', endDate),
      text,
      html: markup,
      replyTo: 'support@2anki.net',
      categories: [EMAIL_CATEGORIES.semesterRenewal],
    };
    try {
      await sendMail(msg);
    } catch (error) {
      console.error(
        `Failed to send semester renewal email to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendSubscriptionClaimConfirmation(
    to: string,
    claimUrl: string
  ): Promise<void> {
    const markup = SUBSCRIPTION_CLAIM_CONFIRMATION_TEMPLATE.replace(
      '{{link}}',
      claimUrl
    );
    const msg = {
      to,
      from: this.defaultSender,
      subject: 'Confirm your 2anki subscription claim',
      text: `Confirm your subscription claim here: ${claimUrl}\n\nThis link expires in 15 minutes.`,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.subscriptionClaim);
    } catch (error) {
      console.error(
        'Failed to send subscription claim confirmation email:',
        error
      );
      throw error;
    }
  }

  async sendEmailChangeConfirmationEmail(
    newEmail: string,
    confirmUrl: string
  ): Promise<void> {
    const markup = EMAIL_CHANGE_CONFIRMATION_TEMPLATE.replace(
      '{{link}}',
      confirmUrl
    );
    const msg = {
      to: newEmail,
      from: this.defaultSender,
      subject: 'Confirm your new 2anki email',
      text: `Confirm your new 2anki email here: ${confirmUrl}\n\nThis link expires in 30 minutes. If you didn't request this, ignore this email.`,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.emailChangeConfirmation);
    } catch (error) {
      console.error('Failed to send email change confirmation email:', error);
      throw error;
    }
  }

  async sendEmailChangeNotificationEmail(
    oldEmail: string,
    newEmail: string
  ): Promise<void> {
    const markup = EMAIL_CHANGE_NOTIFICATION_TEMPLATE.replace(
      '{{newEmail}}',
      escapeHtml(newEmail)
    );
    const msg = {
      to: oldEmail,
      from: this.defaultSender,
      subject: 'A change to your 2anki email was requested',
      text: `Someone asked to change the email on your 2anki account to ${newEmail}. It only takes effect after it's confirmed from the new address, so your current email still works. If this wasn't you, change your password and email support@2anki.net.`,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.emailChangeNotification);
    } catch (error) {
      console.error('Failed to send email change notification email:', error);
      throw error;
    }
  }

  async sendContactConfirmationEmail(to: string): Promise<void> {
    const msg = {
      to,
      from: this.defaultSender,
      subject: 'We got your message',
      text: 'Thanks for writing in. Your message reached us. 2anki is a one-person project, so a reply usually takes a day or two. Want to add something? Reply to this message. It comes straight to support@2anki.net.',
      html: CONTACT_CONFIRMATION_TEMPLATE,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.contactConfirmation);
    } catch (error) {
      console.error('Failed to send contact confirmation email:', error);
      throw error;
    }
  }

  async sendPassClaimConfirmation(
    to: string,
    claimUrl: string,
    passKindLabel: string
  ): Promise<void> {
    const markup = PASS_CLAIM_CONFIRMATION_TEMPLATE.replace(
      '{{link}}',
      claimUrl
    ).replace('{{passKind}}', passKindLabel);
    const msg = {
      to,
      from: this.defaultSender,
      subject: 'Confirm your 2anki pass claim',
      text: `Confirm your pass claim here: ${claimUrl}\n\nThis link expires in 15 minutes.`,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.passClaim);
    } catch (error) {
      console.error('Failed to send pass claim confirmation email:', error);
      throw error;
    }
  }

  async sendAnonymousPassClaimEmail(
    to: string,
    claimUrl: string,
    passKindLabel: string
  ): Promise<void> {
    const markup = ANONYMOUS_PASS_CLAIM_TEMPLATE.replace(
      '{{link}}',
      claimUrl
    ).replace('{{passKind}}', passKindLabel);
    const msg = {
      to,
      from: this.defaultSender,
      subject: `Claim your 2anki ${passKindLabel}`,
      text: `Thanks for buying a 2anki ${passKindLabel}. Claim it to your account here: ${claimUrl}\n\nThis link stays valid for 30 days, and the pass clock starts when you claim it.`,
      html: markup,
      replyTo: 'support@2anki.net',
    };
    try {
      await this.deliver(msg, EMAIL_CATEGORIES.anonymousPassClaim);
    } catch (error) {
      console.error('Failed to send anonymous pass claim email:', error);
      throw error;
    }
  }

  private loadCancellationsSent(): Set<string> {
    try {
      // Ensure .2anki directory exists
      const dir = path.dirname(SUBSCRIPTION_CANCELLATIONS_LOG_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      if (fs.existsSync(SUBSCRIPTION_CANCELLATIONS_LOG_PATH)) {
        const data = fs.readFileSync(
          SUBSCRIPTION_CANCELLATIONS_LOG_PATH,
          'utf8'
        );
        return new Set(JSON.parse(data));
      }
    } catch (error) {
      console.warn('Error loading cancellations log:', error);
    }
    return new Set();
  }

  private saveCancellationSent(subscriptionId: string): void {
    try {
      const cancellationsSent = this.loadCancellationsSent();
      cancellationsSent.add(subscriptionId);
      fs.writeFileSync(
        SUBSCRIPTION_CANCELLATIONS_LOG_PATH,
        JSON.stringify([...cancellationsSent])
      );
    } catch (error) {
      console.error('Error saving cancellation log:', error);
    }
  }

  async sendSubscriptionCancelledEmail(
    email: string,
    name: string,
    subscriptionId: string
  ): Promise<void> {
    const cancellationsSent = this.loadCancellationsSent();
    if (cancellationsSent.has(subscriptionId)) {
      console.log(
        `Skipping ${emailHash(email)} - Cancellation notification already sent for subscription ${subscriptionId}`
      );
      return;
    }

    const markup = SUBSCRIPTION_CANCELLED_TEMPLATE.replace('{{name}}', () =>
      escapeHtml(cleanDeckName(name) ?? 'there')
    );

    const text = htmlToPlainText(markup);

    const msg = {
      to: email,
      from: this.defaultSender,
      subject: 'Your 2anki subscription has been cancelled',
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      await this.deliver(msg, EMAIL_CATEGORIES.subscriptionCancelled);
      this.saveCancellationSent(subscriptionId);
      console.log(
        `Successfully sent cancellation confirmation to ${emailHash(email)}`
      );
    } catch (error) {
      console.error(
        `Failed to send cancellation confirmation to ${emailHash(email)}:`,
        error
      );
      throw error;
    }
  }

  async sendSubscriptionScheduledCancellationEmail(
    email: string,
    name: string,
    cancelDate: Date
  ): Promise<void> {
    const formattedDate = cancelDate.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    const markup = SUBSCRIPTION_SCHEDULED_CANCELLATION_TEMPLATE.replace(
      '{{name}}',
      () => escapeHtml(cleanDeckName(name) ?? 'there')
    ).replace(/{{cancelDate}}/g, formattedDate);

    const text = htmlToPlainText(markup);

    const msg = {
      to: email,
      from: this.defaultSender,
      subject: `Your 2anki subscription cancels on ${formattedDate}`,
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      await this.deliver(
        msg,
        EMAIL_CATEGORIES.subscriptionScheduledCancellation
      );
      console.log(
        `Successfully sent scheduled cancellation notification to ${emailHash(email)}`
      );
    } catch (error) {
      console.error(
        `Failed to send scheduled cancellation notification to ${emailHash(email)}:`,
        error
      );
      throw error;
    }
  }

  async sendSubscriptionResumingSoonEmail(
    email: string,
    resumeDate: Date,
    price: ResumePrice | null
  ): Promise<void> {
    const language = await this.resolveLanguage(email);
    const copy = getEmailStrings(language).subscriptionResumingSoon;
    const formattedDate = resumeDate.toLocaleDateString(
      language === 'de' ? 'de-DE' : 'en-US',
      {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }
    );
    const fill = (line: string) =>
      line
        .replace(/{{resumeDate}}/g, () => formattedDate)
        .replace(/{{amount}}/g, () => price?.amount ?? '');
    const body = resumingSoonBody(copy, price);
    const subject = fill(copy.subject);

    const markup = SUBSCRIPTION_RESUMING_SOON_TEMPLATE.replace(
      '{{heading}}',
      () => fill(copy.heading)
    )
      .replace('{{body}}', () => fill(body))
      .replace('{{nothingToDo}}', () => copy.nothingToDo)
      .replace('{{cancelPrefix}}', () => fill(copy.cancelPrefix))
      .replace('{{cancelLink}}', () => copy.cancelLink)
      .replace('{{cancelSuffix}}', () => fill(copy.cancelSuffix))
      .replace('{{replyLine}}', () => copy.replyLine);

    const text = htmlToPlainText(markup);

    const msg = {
      to: email,
      from: this.defaultSender,
      subject,
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      await this.deliver(msg, EMAIL_CATEGORIES.subscriptionResumingSoon);
      console.log(`Successfully sent resume warning to ${emailHash(email)}`);
    } catch (error) {
      console.error(
        `Failed to send resume warning to ${emailHash(email)}:`,
        error
      );
      throw error;
    }
  }

  async sendParserCanaryAlert(to: string, summary: string): Promise<void> {
    const msg = {
      to,
      cc: SUPPORT_CC_ADDRESS,
      from: this.defaultSender,
      subject: '[2anki] Parser canary failure — fixture count mismatch',
      text: summary,
      replyTo: 'support@2anki.net',
      categories: [EMAIL_CATEGORIES.parserCanary],
    };
    try {
      await sendMail(msg);
    } catch (error) {
      console.error('[parser-canary] failed to send alert email:', error);
      throw error;
    }
  }

  async sendAiSpendAlertEmail(
    to: string,
    subject: string,
    body: string
  ): Promise<void> {
    const msg = {
      to,
      from: this.defaultSender,
      subject,
      text: body,
      replyTo: 'support@2anki.net',
      categories: [EMAIL_CATEGORIES.aiSpendAlert],
    };
    try {
      await sendMail(msg);
    } catch (error) {
      console.error('[ai-spend-guard] failed to send alert email:', error);
      throw error;
    }
  }

  async sendOpsAlertEmail(
    kind: OpsAlertKind,
    to: string,
    subject: string,
    body: string
  ): Promise<void> {
    const msg = {
      to,
      from: this.defaultSender,
      subject,
      text: body,
      replyTo: 'support@2anki.net',
      categories: [EMAIL_CATEGORIES.opsAlert, kind],
    };
    try {
      await sendMail(msg);
    } catch (error) {
      console.error(`[ops-alert] failed to send ${kind} alert email:`, error);
      throw error;
    }
  }

  async sendNotionReconnectEmail(email: string): Promise<void> {
    const ctaUrl = `${process.env.DOMAIN ?? 'https://2anki.net'}/notion`;
    const markup = NOTION_RECONNECT_TEMPLATE.replace('{{ctaUrl}}', ctaUrl);
    const msg = {
      to: email,
      from: this.defaultSender,
      subject: 'Your Notion connection expired',
      text: `2anki lost access to your Notion workspace and can no longer convert your pages. Reconnect at ${ctaUrl}`,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      await this.deliver(msg, EMAIL_CATEGORIES.notionReconnect);
    } catch (error) {
      console.error(
        '[notion-reconnect] failed to send reconnect email:',
        error
      );
      throw error;
    }
  }

  async sendSubscriptionRecoveryEmail(
    to: string,
    paidEmail: string
  ): Promise<void> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const registerUrl = `${domain}/login`;
    const accountUrl = `${domain}/account`;

    const markup = SUBSCRIPTION_RECOVERY_TEMPLATE.replaceAll(
      '{{paidEmail}}',
      () => escapeHtml(paidEmail)
    )
      .replaceAll('{{registerUrl}}', registerUrl)
      .replaceAll('{{accountUrl}}', accountUrl);

    const text = htmlToPlainText(markup);

    const msg = {
      to,
      from: this.defaultSender,
      subject: SUBSCRIPTION_RECOVERY_SUBJECT,
      text,
      html: markup,
      replyTo: 'support@2anki.net',
    };

    try {
      await this.deliver(msg, EMAIL_CATEGORIES.subscriptionRecovery);
    } catch (error) {
      console.error(
        `Failed to send subscription recovery email to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendConfirmEmailNotice(to: string): Promise<boolean> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const markup = CONFIRM_EMAIL_NOTICE_TEMPLATE.replaceAll(
      '{{signInUrl}}',
      `${domain}/login`
    ).replaceAll('{{email}}', () => escapeHtml(to));
    const text = htmlToPlainText(markup);

    try {
      const delivered = await this.deliver(
        {
          to,
          from: this.defaultSender,
          subject: CONFIRM_EMAIL_NOTICE_SUBJECT,
          text,
          html: markup,
          replyTo: 'support@2anki.net',
        },
        EMAIL_CATEGORIES.confirmEmailNotice
      );
      return delivered != null;
    } catch (error) {
      console.error(
        `Failed to send confirm email notice to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendConfirmEmailFollowUp(
    to: string,
    signInToken: string
  ): Promise<boolean> {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    const signInUrl = `${domain}/auth/magic?token=${encodeURIComponent(signInToken)}&redirect=${encodeURIComponent('/upload')}`;
    const markup = CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE.replaceAll(
      '{{signInUrl}}',
      () => signInUrl
    )
      .replaceAll('{{loginUrl}}', () => `${domain}/login`)
      .replaceAll('{{email}}', () => escapeHtml(to));
    const text = htmlToPlainText(markup);

    try {
      const delivered = await this.deliver(
        {
          to,
          from: this.defaultSender,
          subject: CONFIRM_EMAIL_FOLLOW_UP_SUBJECT,
          text,
          html: markup,
          replyTo: 'support@2anki.net',
        },
        EMAIL_CATEGORIES.confirmEmailFollowUp
      );
      return delivered != null;
    } catch (error) {
      console.error(
        `Failed to send confirm email follow-up to ${emailHash(to)}:`,
        error
      );
      throw error;
    }
  }

  async sendLowRatingFeedbackEmail(
    params: LowRatingFeedbackEmailParams
  ): Promise<void> {
    const comment =
      params.comment != null && params.comment.trim().length > 0
        ? params.comment
        : null;
    const latestJob =
      params.latestJobId == null
        ? '(none)'
        : `${params.latestJobId} (${params.latestJobStatus ?? 'unknown'})`;
    const latestDeck =
      params.latestUploadId == null
        ? '(none stored)'
        : `${params.latestUploadId}, built ${params.latestUploadAt?.toISOString() ?? 'at an unknown time'}`;

    const addressLabel = params.accountEmailVerified
      ? 'verified account'
      : 'matches the account, not verified';
    const accountTextLines = params.matchesAccount
      ? [
          `Plan: ${params.plan ?? 'free'}`,
          `User ID: ${params.userId ?? '(unknown)'}`,
          `Latest job: ${latestJob}`,
          `Latest deck (My Decks): ${latestDeck}`,
          `Address (${addressLabel}): ${params.replyTo}`,
        ]
      : [
          `Address: ${params.replyTo} (unverified, typed into the feedback form)`,
        ];

    const accountHtmlLines = params.matchesAccount
      ? [
          `<li>Plan: ${escapeHtml(params.plan ?? 'free')}</li>`,
          `<li>User ID: ${escapeHtml(params.userId ?? '(unknown)')}</li>`,
          `<li>Latest job: ${escapeHtml(latestJob)}</li>`,
          `<li>Latest deck (My Decks): ${escapeHtml(latestDeck)}</li>`,
          `<li>Address (${addressLabel}): ${escapeHtml(params.replyTo)}</li>`,
        ]
      : [
          `<li>Address: ${escapeHtml(params.replyTo)} (unverified, typed into the feedback form)</li>`,
        ];

    const textLines = [
      `A user left a ${params.rating}/5 rating and asked to be contacted.`,
      'Reply to this email to answer them.',
      '',
      `Rating: ${params.rating}/5`,
      `Page: ${params.page}`,
      ...accountTextLines,
      '',
      'Comment:',
      comment ?? '(no comment)',
    ];

    const html = [
      `<p>A user left a ${params.rating}/5 rating and asked to be contacted.</p>`,
      '<p><strong>Reply to this email to answer them.</strong></p>',
      '<ul>',
      `<li>Rating: ${params.rating}/5</li>`,
      `<li>Page: ${escapeHtml(params.page)}</li>`,
      ...accountHtmlLines,
      '</ul>',
      '<p>Comment:</p>',
      `<blockquote>${comment == null ? '(no comment)' : escapeHtml(comment)}</blockquote>`,
    ].join('\n');

    const msg = {
      to: SUPPORT_EMAIL_ADDRESS,
      cc: SUPPORT_CC_ADDRESS,
      from: DEFAULT_SENDER,
      replyTo: params.replyTo,
      // Support answers by replying, so the person reads this subject too.
      subject: `Your ${params.rating}/5 rating on 2anki`,
      text: textLines.join('\n'),
      html,
      categories: [EMAIL_CATEGORIES.lowRatingFeedback],
      trackingSettings: SUPPORT_NOTIFICATION_TRACKING,
    };

    await sendWithRetry(() => sendMail(msg));
  }
}

export class UnimplementedEmailService
  implements IEmailService, AiGiftReminderMailer
{
  sendConversionEmail(
    email: string,
    filename: string,
    contents: Buffer,
    cardCount?: number
  ): void {
    console.info(
      'sendConversionEmail not handled',
      email,
      filename,
      contents,
      cardCount
    );
  }

  async sendConversionLinkEmail(
    email: string,
    filename: string,
    link: string,
    cardCount?: number
  ): Promise<void> {
    console.info('sendConversionLinkEmail not handled');
  }

  sendContactEmail(
    name: string,
    email: string,
    message: string,
    attachments: Express.Multer.File[]
  ): Promise<EmailResponse> {
    console.info('sendContactEmail not handled');
    return Promise.resolve({ didSend: false });
  }

  sendSubscriptionCancelledEmail(
    email: string,
    name: string,
    subscriptionId: string
  ): Promise<void> {
    console.info(
      'sendSubscriptionCancelledEmail not handled',
      email,
      name,
      subscriptionId
    );
    return Promise.resolve();
  }

  sendSubscriptionScheduledCancellationEmail(
    email: string,
    name: string,
    cancelDate: Date
  ): Promise<void> {
    console.info(
      'sendSubscriptionScheduledCancellationEmail not handled',
      email,
      name,
      cancelDate
    );
    return Promise.resolve();
  }

  sendSubscriptionResumingSoonEmail(
    email: string,
    resumeDate: Date,
    price: ResumePrice | null
  ): Promise<void> {
    console.info(
      'sendSubscriptionResumingSoonEmail not handled',
      email,
      resumeDate,
      price
    );
    return Promise.resolve();
  }

  async sendMagicLinkEmail(
    email: string,
    token: string,
    purpose: 'login' | 'password_reset',
    redirect?: string
  ): Promise<MagicLinkSendResult> {
    console.info('sendMagicLinkEmail not handled');
    return { suppressed: false };
  }

  async sendReEngagementEmail(
    to: string,
    name: string,
    token: string
  ): Promise<CampaignSendResult> {
    console.info('sendReEngagementEmail not handled');
    return { suppressed: false };
  }

  async sendInactivityWarningEmail(
    to: string,
    token: string,
    deletesOn: Date,
    lastConversion?: { deckName: string } | null
  ): Promise<CampaignSendResult> {
    console.info('sendInactivityWarningEmail not handled');
    return { suppressed: false };
  }

  async sendAbandonedCheckoutRecoveryEmail(
    to: string,
    token: string
  ): Promise<CampaignSendResult> {
    console.info('sendAbandonedCheckoutRecoveryEmail not handled');
    return { suppressed: false };
  }

  async sendPassEndingEmail(
    to: string,
    token: string,
    passLabel: string
  ): Promise<void> {
    console.info('sendPassEndingEmail not handled');
  }

  async sendSemesterPassEndingEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void> {
    console.info('sendSemesterPassEndingEmail not handled');
  }

  async sendSemesterRenewalEmail(
    to: string,
    token: string,
    expiresAt: Date
  ): Promise<void> {
    console.info('sendSemesterRenewalEmail not handled');
  }

  async sendParserCanaryAlert(to: string, summary: string): Promise<void> {
    console.info('sendParserCanaryAlert not handled', to, summary);
  }

  async previewAiGiftReminderEmail(
    _to: string,
    credits: number,
    endsAt: Date
  ): Promise<RenderedEmail> {
    return renderAiGiftReminderEmail({
      language: null,
      token: 'preview',
      credits,
      endsAt,
    });
  }

  async sendAiGiftReminderEmail(
    _to: string,
    _token: string,
    credits: number,
    _endsAt: Date
  ): Promise<void> {
    console.info('sendAiGiftReminderEmail not handled', credits);
  }

  async sendNotionReconnectEmail(email: string): Promise<void> {
    console.info('sendNotionReconnectEmail not handled', email);
  }

  async sendAiSpendAlertEmail(
    to: string,
    subject: string,
    _body: string
  ): Promise<void> {
    console.info('sendAiSpendAlertEmail not handled', to, subject);
  }

  async sendOpsAlertEmail(
    kind: OpsAlertKind,
    to: string,
    subject: string,
    _body: string
  ): Promise<void> {
    console.info('sendOpsAlertEmail not handled', kind, to, subject);
  }

  async sendSubscriptionClaimConfirmation(
    _to: string,
    _claimUrl: string
  ): Promise<void> {
    console.info('sendSubscriptionClaimConfirmation not handled');
  }

  async sendContactConfirmationEmail(_to: string): Promise<void> {
    console.info('sendContactConfirmationEmail not handled');
  }

  async sendPassClaimConfirmation(
    _to: string,
    _claimUrl: string,
    _passKindLabel: string
  ): Promise<void> {
    console.info('sendPassClaimConfirmation not handled');
  }

  async sendAnonymousPassClaimEmail(
    _to: string,
    _claimUrl: string,
    _passKindLabel: string
  ): Promise<void> {
    console.info('sendAnonymousPassClaimEmail not handled');
  }

  async sendSubscriptionRecoveryEmail(
    to: string,
    paidEmail: string
  ): Promise<void> {
    console.info('sendSubscriptionRecoveryEmail not handled', to, paidEmail);
  }

  async sendConfirmEmailNotice(to: string): Promise<boolean> {
    console.info('sendConfirmEmailNotice not handled', to);
    return false;
  }

  async sendConfirmEmailFollowUp(
    _to: string,
    _signInToken: string
  ): Promise<boolean> {
    console.info('sendConfirmEmailFollowUp not handled');
    return false;
  }

  async isRecipientSuppressed(_email: string): Promise<boolean> {
    return false;
  }

  async sendEmailChangeConfirmationEmail(
    _newEmail: string,
    _confirmUrl: string
  ): Promise<void> {
    console.info('sendEmailChangeConfirmationEmail not handled');
  }

  async sendEmailChangeNotificationEmail(
    _oldEmail: string,
    _newEmail: string
  ): Promise<void> {
    console.info('sendEmailChangeNotificationEmail not handled');
  }

  async sendLowRatingFeedbackEmail(
    _params: LowRatingFeedbackEmailParams
  ): Promise<void> {
    console.info('sendLowRatingFeedbackEmail not handled');
  }
}

export const createEmailService = (
  apiKey: string,
  database: Knex
): EmailService => {
  const suppressionRepository = new SuppressionEventsRepository(database);
  const usersRepository = new UsersRepository(database);
  const optOutRepository = new EmailOptOutRepository(database);
  return new EmailService(
    apiKey,
    DEFAULT_SENDER,
    (email) => suppressionRepository.isSuppressed(emailHash(email)),
    (email) => usersRepository.getLanguageByEmail(email),
    (email) => optOutRepository.isOptedOut(emailHash(email))
  );
};

export const getDefaultEmailService = () => {
  if (process.env.SENDGRID_API_KEY !== undefined) {
    return createEmailService(process.env.SENDGRID_API_KEY, getDatabase());
  }
  return new UnimplementedEmailService();
};
