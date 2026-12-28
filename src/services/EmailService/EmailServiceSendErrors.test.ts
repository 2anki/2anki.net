import { inspect } from 'node:util';
import { vi } from 'vitest';
const send = vi.hoisted(() => vi.fn());

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';

const API_KEY = 'SG.leaked-key-value';
const RECIPIENT = 'reader@example.com';

function transportError() {
  return Object.assign(new Error('connect ETIMEDOUT 203.0.113.7:443'), {
    code: 'ETIMEDOUT',
    config: {
      headers: { Authorization: `Bearer ${API_KEY}` },
      data: JSON.stringify({
        personalizations: [{ to: [{ email: RECIPIENT }] }],
      }),
    },
  });
}

function rendered(value: unknown): string {
  return inspect(value, { depth: 20 });
}

describe('EmailService send failures', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  let service: EmailService;

  beforeEach(() => {
    vi.clearAllMocks();
    send.mockRejectedValue(transportError());
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    service = new EmailService('test-key', DEFAULT_SENDER);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['magic link', () => service.sendMagicLinkEmail(RECIPIENT, 'tok', 'login')],
    [
      'inactivity warning',
      () =>
        service.sendInactivityWarningEmail(
          RECIPIENT,
          'tok',
          new Date('2026-12-27T10:00:00Z')
        ),
    ],
    [
      'resuming soon',
      () =>
        service.sendSubscriptionResumingSoonEmail(
          RECIPIENT,
          new Date('2026-11-01T00:00:00Z'),
          { amount: '$7.99', interval: 'month' }
        ),
    ],
    [
      'AI spend alert',
      () => service.sendAiSpendAlertEmail(RECIPIENT, 'Spend alert', 'body'),
    ],
    [
      'ops alert',
      () =>
        service.sendOpsAlertEmail(
          'metric-tripwire',
          RECIPIENT,
          'Tripwire alert',
          'body'
        ),
    ],
    ['Notion reconnect', () => service.sendNotionReconnectEmail(RECIPIENT)],
    [
      'deck ready',
      () => service.sendConversionEmail(RECIPIENT, 'deck', Buffer.from('apkg')),
    ],
  ])(
    'rethrows a %s failure with only its code and message',
    async (_label, sendEmail) => {
      const error = await Promise.resolve(sendEmail()).catch((e) => e);

      expect(error).toMatchObject({
        code: 'ETIMEDOUT',
        message: 'connect ETIMEDOUT 203.0.113.7:443',
      });
      expect(rendered(error)).not.toContain(API_KEY);
      expect(rendered(error)).not.toContain(RECIPIENT);
    }
  );

  it('never logs the API key, the request body or the recipient', async () => {
    await service.sendNotionReconnectEmail(RECIPIENT).catch(() => undefined);
    await service
      .sendInactivityWarningEmail(
        RECIPIENT,
        'tok',
        new Date('2026-12-27T10:00:00Z')
      )
      .catch(() => undefined);
    await service
      .sendPassEndingEmail(RECIPIENT, 'tok', 'Week Pass')
      .catch(() => undefined);

    expect(errorLog).toHaveBeenCalledTimes(3);
    const logged = rendered(errorLog.mock.calls);
    expect(logged).toContain('ETIMEDOUT');
    expect(logged).not.toContain(API_KEY);
    expect(logged).not.toContain('personalizations');
    expect(logged).not.toContain(RECIPIENT);
  });

  it('keeps the recipient out of the log when SendGrid refuses an anonymous pass claim email', async () => {
    send.mockRejectedValue(
      Object.assign(new Error('Bad Request'), {
        code: 400,
        response: {
          body: {
            errors: [
              {
                message: `Invalid recipient ${RECIPIENT} for cus_LoggedTest123abc`,
              },
            ],
          },
        },
      })
    );

    await service
      .sendAnonymousPassClaimEmail(
        RECIPIENT,
        'https://2anki.net/account/claim?token=t',
        'Day Pass'
      )
      .catch(() => undefined);

    const logged = rendered(errorLog.mock.calls);
    expect(logged).toContain('Failed to send anonymous pass claim email');
    expect(logged).toContain('Bad Request');
    expect(logged).not.toContain(RECIPIENT);
    expect(logged).not.toContain('cus_LoggedTest123abc');
  });

  describe('when SendGrid refuses a send with the recipient in its reason', () => {
    const LEAKED_ADDRESS = 'someone@example.test';
    const LEAKED_CUSTOMER = 'cus_test123';

    beforeEach(() => {
      send.mockRejectedValue(
        Object.assign(new Error('Bad Request'), {
          code: 400,
          response: {
            body: {
              errors: [
                {
                  message: `Invalid recipient ${LEAKED_ADDRESS} for ${LEAKED_CUSTOMER}`,
                },
              ],
            },
          },
        })
      );
    });

    it.each([
      [
        'contact form',
        'Error sending email',
        () => service.sendContactEmail('Reader', LEAKED_ADDRESS, 'hi', []),
      ],
      [
        'magic link',
        'Failed to send magic link email',
        () => service.sendMagicLinkEmail(LEAKED_ADDRESS, 'tok', 'login'),
      ],
      [
        'inactivity warning',
        'Failed to send inactivity warning',
        () =>
          service.sendInactivityWarningEmail(
            LEAKED_ADDRESS,
            'tok',
            new Date('2026-12-27T10:00:00Z')
          ),
      ],
      [
        'pass ending',
        'Failed to send pass ending email',
        () => service.sendPassEndingEmail(LEAKED_ADDRESS, 'tok', 'Week Pass'),
      ],
      [
        'semester pass ending',
        'Failed to send pass ending email',
        () =>
          service.sendSemesterPassEndingEmail(
            LEAKED_ADDRESS,
            'tok',
            new Date('2027-01-31T00:00:00Z')
          ),
      ],
      [
        'AI gift reminder',
        'Failed to send AI gift reminder',
        () =>
          service.sendAiGiftReminderEmail(
            LEAKED_ADDRESS,
            'tok',
            50,
            new Date('2027-01-31T00:00:00Z')
          ),
      ],
      [
        'semester renewal',
        'Failed to send semester renewal email',
        () =>
          service.sendSemesterRenewalEmail(
            LEAKED_ADDRESS,
            'tok',
            new Date('2027-01-31T00:00:00Z')
          ),
      ],
      [
        'subscription claim confirmation',
        'Failed to send subscription claim confirmation email',
        () =>
          service.sendSubscriptionClaimConfirmation(
            LEAKED_ADDRESS,
            'https://2anki.net/account/claim?token=t'
          ),
      ],
      [
        'email change confirmation',
        'Failed to send email change confirmation email',
        () =>
          service.sendEmailChangeConfirmationEmail(
            LEAKED_ADDRESS,
            'https://2anki.net/account/email/confirm?token=t'
          ),
      ],
      [
        'email change notification',
        'Failed to send email change notification email',
        () =>
          service.sendEmailChangeNotificationEmail(
            LEAKED_ADDRESS,
            'new@example.test'
          ),
      ],
      [
        'account deletion code',
        'Failed to send account deletion code email',
        () => service.sendAccountDeletionCodeEmail(LEAKED_ADDRESS, '123456'),
      ],
      [
        'account deleted notice',
        'Failed to send account deleted notice email',
        () => service.sendAccountDeletedNoticeEmail(LEAKED_ADDRESS, null),
      ],
      [
        'contact confirmation',
        'Failed to send contact confirmation email',
        () => service.sendContactConfirmationEmail(LEAKED_ADDRESS),
      ],
      [
        'pass claim confirmation',
        'Failed to send pass claim confirmation email',
        () =>
          service.sendPassClaimConfirmation(
            LEAKED_ADDRESS,
            'https://2anki.net/account/claim?token=t&kind=pass',
            'Week Pass'
          ),
      ],
      [
        'subscription cancelled',
        'Failed to send cancellation confirmation',
        () =>
          service.sendSubscriptionCancelledEmail(
            LEAKED_ADDRESS,
            'Reader',
            'sub_log_redaction_probe'
          ),
      ],
      [
        'scheduled cancellation',
        'Failed to send scheduled cancellation notification',
        () =>
          service.sendSubscriptionScheduledCancellationEmail(
            LEAKED_ADDRESS,
            'Reader',
            new Date('2027-01-31T00:00:00Z')
          ),
      ],
      [
        'resuming soon',
        'Failed to send resume warning',
        () =>
          service.sendSubscriptionResumingSoonEmail(
            LEAKED_ADDRESS,
            new Date('2026-11-01T00:00:00Z'),
            { amount: '$7.99', interval: 'month' }
          ),
      ],
      [
        'parser canary alert',
        '[parser-canary] failed to send alert email',
        () => service.sendParserCanaryAlert(LEAKED_ADDRESS, 'summary'),
      ],
      [
        'AI spend alert',
        '[ai-spend-guard] failed to send alert email',
        () => service.sendAiSpendAlertEmail(LEAKED_ADDRESS, 'Spend', 'body'),
      ],
      [
        'ops alert',
        '[ops-alert] failed to send metric-tripwire alert email',
        () =>
          service.sendOpsAlertEmail(
            'metric-tripwire',
            LEAKED_ADDRESS,
            'Tripwire alert',
            'body'
          ),
      ],
      [
        'Notion reconnect',
        '[notion-reconnect] failed to send reconnect email',
        () => service.sendNotionReconnectEmail(LEAKED_ADDRESS),
      ],
      [
        'subscription recovery',
        'Failed to send subscription recovery email',
        () =>
          service.sendSubscriptionRecoveryEmail(
            LEAKED_ADDRESS,
            'paid@example.test'
          ),
      ],
      [
        'confirm email notice',
        'Failed to send confirm email notice',
        () => service.sendConfirmEmailNotice(LEAKED_ADDRESS),
      ],
      [
        'confirm email follow-up',
        'Failed to send confirm email follow-up',
        () => service.sendConfirmEmailFollowUp(LEAKED_ADDRESS, 'tok'),
      ],
    ])(
      'keeps the recipient and customer id out of the %s failure log',
      async (_label, logLabel, sendEmail) => {
        await Promise.resolve(sendEmail()).catch(() => undefined);

        const logged = rendered(errorLog.mock.calls);
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(logged).toContain(logLabel);
        expect(logged).toContain('Bad Request');
        expect(logged).not.toContain(LEAKED_ADDRESS);
        expect(logged).not.toContain(LEAKED_CUSTOMER);
      }
    );
  });

  it('still retries a transient failure, since the code survives', async () => {
    vi.useFakeTimers();
    send.mockReset();
    send
      .mockRejectedValueOnce(transportError())
      .mockResolvedValue([{ statusCode: 202 }, {}]);

    const pending = service.sendContactEmail('Reader', RECIPIENT, 'hi', []);
    await vi.runAllTimersAsync();

    expect(await pending).toEqual({ didSend: true });
    expect(send).toHaveBeenCalledTimes(2);
  });
});
