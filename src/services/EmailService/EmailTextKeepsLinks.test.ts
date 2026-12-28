import { vi } from 'vitest';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const patched = { ...actual, writeFileSync: vi.fn(), mkdirSync: vi.fn() };
  return { ...patched, default: patched };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';

type SentMessage = { text: string; html: string };
type Send = (service: EmailService) => Promise<unknown>;

const HOMEPAGE = 'https://2anki.net';
const expiresAt = new Date(Date.UTC(2026, 11, 3, 14, 30));
const link = 'https://2anki.net/c?token=a&x=1';

const sends: Array<[string, string, Send]> = [
  [
    'convert.html',
    'deck ready, attached',
    (s) => s.sendConversionEmail('a@example.com', 'Deck', Buffer.from('x'), 34),
  ],
  [
    'convert-link.html',
    'deck ready, download link',
    (s) => s.sendConversionLinkEmail('a@example.com', 'Deck', link, 34),
  ],
  [
    'magic-link.html',
    'magic link, login',
    (s) => s.sendMagicLinkEmail('a@example.com', 'tok', 'login', '/upload'),
  ],
  [
    'magic-link.html',
    'magic link, password reset',
    (s) => s.sendMagicLinkEmail('a@example.com', 'tok', 'password_reset'),
  ],
  [
    'inactivity-warning.html',
    'inactivity warning',
    (s) => s.sendInactivityWarningEmail('a@example.com', 'tok', expiresAt),
  ],
  [
    'pass-ending.html',
    'pass ending',
    (s) => s.sendPassEndingEmail('a@example.com', 'tok', 'Week Pass'),
  ],
  [
    'pass-ending.html',
    'semester pass ending',
    (s) => s.sendSemesterPassEndingEmail('a@example.com', 'tok', expiresAt),
  ],
  [
    'semester-renewal.html',
    'semester renewal',
    (s) => s.sendSemesterRenewalEmail('a@example.com', 'tok', expiresAt),
  ],
  [
    'ai-gift-reminder.html',
    'AI gift reminder',
    (s) => s.sendAiGiftReminderEmail('a@example.com', 'tok', 100, expiresAt),
  ],
  [
    'subscription-claim-confirmation.html',
    'subscription claim',
    (s) => s.sendSubscriptionClaimConfirmation('a@example.com', link),
  ],
  [
    'email-change-confirmation.html',
    'email change confirmation',
    (s) => s.sendEmailChangeConfirmationEmail('b@example.com', link),
  ],
  [
    'email-change-notification.html',
    'email change notification',
    (s) => s.sendEmailChangeNotificationEmail('a@example.com', 'b@example.com'),
  ],
  [
    'account-deletion-code.html',
    'account deletion code',
    (s) => s.sendAccountDeletionCodeEmail('a@example.com', '123456'),
  ],
  [
    'account-deleted-notice.html',
    'account deleted notice',
    (s) => s.sendAccountDeletedNoticeEmail('a@example.com', null),
  ],
  [
    'contact-confirmation.html',
    'contact confirmation',
    (s) => s.sendContactConfirmationEmail('a@example.com'),
  ],
  [
    'pass-claim-confirmation.html',
    'pass claim',
    (s) => s.sendPassClaimConfirmation('a@example.com', link, 'Week Pass'),
  ],
  [
    'anonymous-pass-claim.html',
    'anonymous pass claim',
    (s) => s.sendAnonymousPassClaimEmail('a@example.com', link, 'Week Pass'),
  ],
  [
    'subscription-cancelled.html',
    'subscription cancelled',
    (s) =>
      s.sendSubscriptionCancelledEmail(
        'a@example.com',
        'Sam',
        `sub_links_${crypto.randomUUID()}`
      ),
  ],
  [
    'subscription-scheduled-cancellation.html',
    'subscription cancellation scheduled',
    (s) =>
      s.sendSubscriptionScheduledCancellationEmail(
        'a@example.com',
        'Sam',
        expiresAt
      ),
  ],
  [
    'subscription-resuming-soon.html',
    'subscription resuming',
    (s) =>
      s.sendSubscriptionResumingSoonEmail('a@example.com', expiresAt, {
        amount: '$7.99',
        interval: 'month',
      }),
  ],
  [
    'notion-reconnect.html',
    'notion reconnect',
    (s) => s.sendNotionReconnectEmail('a@example.com'),
  ],
  [
    'subscription-recovery.html',
    'subscription recovery',
    (s) => s.sendSubscriptionRecoveryEmail('a@example.com', 'a@example.com'),
  ],
  [
    'confirm-email-notice.html',
    'confirm email notice',
    (s) => s.sendConfirmEmailNotice('a@example.com'),
  ],
  [
    'confirm-email-follow-up.html',
    'confirm email follow-up',
    (s) => s.sendConfirmEmailFollowUp('a@example.com', 'sign-in-token'),
  ],
];

function linksTheReaderNeeds(html: string): string[] {
  const $ = cheerio.load(html);
  return $('a[href]')
    .map((_, el) => $(el).attr('href') ?? '')
    .get()
    .filter((href) => href !== HOMEPAGE && !href.startsWith('mailto:'));
}

describe('plain text keeps the links of the HTML email', () => {
  it('covers every template', () => {
    const templates = fs
      .readdirSync(path.join(__dirname, 'templates'))
      .filter((name) => name.endsWith('.html'));

    expect(new Set(sends.map(([template]) => template))).toEqual(
      new Set(templates)
    );
  });

  describe.each(['en', 'de'])('rendered in %s', (language) => {
    const service = new EmailService(
      'test-key',
      DEFAULT_SENDER,
      undefined,
      async () => language
    );

    beforeEach(() => {
      send.mockClear();
    });

    it.each(sends)('%s: %s', async (_template, _name, run) => {
      await run(service);
      const msg = send.mock.calls[0][0] as SentMessage;
      const dropped = linksTheReaderNeeds(msg.html).filter(
        (href) => !msg.text.includes(href)
      );

      expect(dropped).toEqual([]);
    });
  });
});
