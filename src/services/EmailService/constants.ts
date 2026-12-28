import path from 'path';
import fs from 'fs';
import * as os from 'os';

export const EMAIL_TEMPLATES_DIRECTORY = path.join(__dirname, 'templates');

export const CONVERT_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'convert.html'),
  'utf8'
);

export const CONVERT_LINK_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'convert-link.html'),
  'utf8'
);

export const DEFAULT_SENDER = '2anki.net <info@2anki.net>';

export const SUBSCRIPTION_CANCELLED_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'subscription-cancelled.html'),
  'utf8'
);

export const SUBSCRIPTION_CANCELLATIONS_LOG_PATH = path.join(
  os.homedir(),
  '.2anki',
  'subscriptions-cancelled-sent.json'
);

export const SUBSCRIPTION_SCHEDULED_CANCELLATION_TEMPLATE = fs.readFileSync(
  path.join(
    EMAIL_TEMPLATES_DIRECTORY,
    'subscription-scheduled-cancellation.html'
  ),
  'utf8'
);

export const SUBSCRIPTION_RESUMING_SOON_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'subscription-resuming-soon.html'),
  'utf8'
);

export const MAGIC_LINK_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'magic-link.html'),
  'utf8'
);

export const INACTIVITY_WARNING_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'inactivity-warning.html'),
  'utf8'
);

export const PASS_ENDING_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'pass-ending.html'),
  'utf8'
);

export const SEMESTER_RENEWAL_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'semester-renewal.html'),
  'utf8'
);

export const AI_GIFT_REMINDER_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'ai-gift-reminder.html'),
  'utf8'
);

export const NOTION_RECONNECT_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'notion-reconnect.html'),
  'utf8'
);

export const CONTACT_CONFIRMATION_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'contact-confirmation.html'),
  'utf8'
);

export const SUBSCRIPTION_CLAIM_CONFIRMATION_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'subscription-claim-confirmation.html'),
  'utf8'
);

export const PASS_CLAIM_CONFIRMATION_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'pass-claim-confirmation.html'),
  'utf8'
);

export const ANONYMOUS_PASS_CLAIM_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'anonymous-pass-claim.html'),
  'utf8'
);

export const CONFIRM_EMAIL_NOTICE_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'confirm-email-notice.html'),
  'utf8'
);

export const CONFIRM_EMAIL_FOLLOW_UP_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'confirm-email-follow-up.html'),
  'utf8'
);

export const SUBSCRIPTION_RECOVERY_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'subscription-recovery.html'),
  'utf8'
);

export const EMAIL_CATEGORIES = {
  deckReady: 'deck-ready',
  deckReadyLink: 'deck-ready-link',
  contactForm: 'contact-form',
  magicLinkLogin: 'magic-link-login',
  magicLinkPasswordReset: 'magic-link-password-reset',
  // Retired sender: kept so late SendGrid bounce and spam events for day-three emails already delivered still reach suppression.
  reEngagement: 're-engagement',
  inactivityWarning: 'inactivity-warning',
  // Retired sender: kept for late bounce and spam events, as above.
  abandonedCheckoutRecovery: 'abandoned-checkout-recovery',
  passEnding: 'pass-ending',
  semesterRenewal: 'semester-renewal',
  aiGiftReminder: 'ai-gift-reminder',
  subscriptionClaim: 'subscription-claim',
  contactConfirmation: 'contact-confirmation',
  passClaim: 'pass-claim',
  anonymousPassClaim: 'anonymous-pass-claim',
  subscriptionCancelled: 'subscription-cancelled',
  subscriptionScheduledCancellation: 'subscription-scheduled-cancellation',
  subscriptionResumingSoon: 'resuming-soon',
  parserCanary: 'parser-canary',
  aiSpendAlert: 'ai-spend-alert',
  opsAlert: 'ops-alert',
  notionReconnect: 'notion-reconnect',
  subscriptionRecovery: 'subscription-recovery',
  confirmEmailNotice: 'confirm-email-notice',
  confirmEmailFollowUp: 'confirm-email-follow-up',
  emailChangeConfirmation: 'email-change-confirmation',
  emailChangeNotification: 'email-change-notification',
  accountDeletionCode: 'account-deletion-code',
  accountDeletedNotice: 'account-deleted-notice',
  lowRatingFeedback: 'low-rating-feedback',
  unlinkedSubscription: 'unlinked-subscription',
} as const;
export const EMAIL_CHANGE_CONFIRMATION_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'email-change-confirmation.html'),
  'utf8'
);

export const EMAIL_CHANGE_NOTIFICATION_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'email-change-notification.html'),
  'utf8'
);

export const ACCOUNT_DELETION_CODE_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'account-deletion-code.html'),
  'utf8'
);

export const ACCOUNT_DELETED_NOTICE_TEMPLATE = fs.readFileSync(
  path.join(EMAIL_TEMPLATES_DIRECTORY, 'account-deleted-notice.html'),
  'utf8'
);
