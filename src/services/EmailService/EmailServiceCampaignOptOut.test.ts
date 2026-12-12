import { vi } from 'vitest';
import type { Knex } from 'knex';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { createEmailService, EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';
import { EmailOptOutRepository } from '../../data_layer/EmailOptOutRepository';
import { EmailPreferencesRepository } from '../../data_layer/EmailPreferencesRepository';
import { UnsubscribeRecipientRepository } from '../../data_layer/UnsubscribeRecipientRepository';
import { UnsubscribeByTokenUseCase } from '../../usecases/email/UnsubscribeByTokenUseCase';
import { createUnsubscribeDatabase } from '../../test/fakes/unsubscribeDatabase';

const TO = 'reader@example.com';
const TOKEN = 'tok-1';
const ENDS_AT = new Date('2026-12-20T12:00:00Z');

type CampaignSend = (service: EmailService) => Promise<void>;

const INACTIVITY_WARNING: CampaignSend = (s) =>
  s.sendInactivityWarningEmail(TO, TOKEN);

const CAMPAIGN_SENDS: Array<[string, CampaignSend]> = [
  ['day-three', (s) => s.sendReEngagementEmail(TO, 'Reader', TOKEN)],
  [
    'abandoned checkout',
    (s) => s.sendAbandonedCheckoutRecoveryEmail(TO, TOKEN),
  ],
  ['pass ending', (s) => s.sendPassEndingEmail(TO, TOKEN, 'Week Pass')],
  [
    'semester pass ending',
    (s) => s.sendSemesterPassEndingEmail(TO, TOKEN, ENDS_AT),
  ],
  ['semester renewal', (s) => s.sendSemesterRenewalEmail(TO, TOKEN, ENDS_AT)],
  ['AI gift reminder', (s) => s.sendAiGiftReminderEmail(TO, TOKEN, 5, ENDS_AT)],
];

interface SentMessage {
  to: string;
  headers?: Record<string, string>;
}

function serviceWithOptOut(isOptedOut: (email: string) => Promise<boolean>) {
  return new EmailService(
    'test-key',
    DEFAULT_SENDER,
    async () => false,
    async () => null,
    isOptedOut
  );
}

describe('campaign email opt-out and one-click unsubscribe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('DOMAIN', 'https://2anki.net');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe.each(CAMPAIGN_SENDS)('the %s email', (_label, sendCampaign) => {
    it('carries the one-click unsubscribe headers for its own token', async () => {
      await sendCampaign(serviceWithOptOut(async () => false));

      const msg = send.mock.calls[0][0] as SentMessage;
      expect(msg.headers).toEqual({
        'List-Unsubscribe': '<https://2anki.net/unsubscribe?uid=tok-1>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
    });

    it('is not sent to an address that opted out', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => undefined);

      await sendCampaign(serviceWithOptOut(async (email) => email === TO));

      expect(send).not.toHaveBeenCalled();
    });

    it('is sent when the opt-out lookup fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await sendCampaign(
        serviceWithOptOut(async () => {
          throw new Error('database unavailable');
        })
      );

      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it('gives the inactivity warning the one-click unsubscribe headers', async () => {
    await INACTIVITY_WARNING(serviceWithOptOut(async () => false));

    expect((send.mock.calls[0][0] as SentMessage).headers).toEqual({
      'List-Unsubscribe': '<https://2anki.net/unsubscribe?uid=tok-1>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('still sends the inactivity warning to an opted-out address, since the account deletion that follows needs it delivered', async () => {
    await INACTIVITY_WARNING(serviceWithOptOut(async () => true));

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('still sends a sign-in link to an address that opted out of campaigns', async () => {
    await serviceWithOptOut(async () => true).sendMagicLinkEmail(
      TO,
      'magic-tok',
      'login'
    );

    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0][0] as SentMessage).headers).toBeUndefined();
  });

  describe('a guest who unsubscribed from the abandoned-checkout email', () => {
    let database: Knex;

    beforeEach(async () => {
      database = await createUnsubscribeDatabase();
      await database('abandoned_checkout_recovery_emails').insert({
        session_id: 'cs_guest',
        user_email: 'guest@example.com',
        token: 'guest-tok',
      });
    });

    afterEach(async () => {
      await database.destroy();
    });

    it('gets no second abandoned-checkout email', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await new UnsubscribeByTokenUseCase(
        new UnsubscribeRecipientRepository(database),
        new EmailOptOutRepository(database),
        new EmailPreferencesRepository(database)
      ).execute('guest-tok');

      await createEmailService(
        'test-key',
        database
      ).sendAbandonedCheckoutRecoveryEmail('guest@example.com', 'second-tok');

      expect(send).not.toHaveBeenCalled();
    });

    it('still gets the email at an address that never unsubscribed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await createEmailService(
        'test-key',
        database
      ).sendAbandonedCheckoutRecoveryEmail('guest@example.com', 'first-tok');

      expect(send).toHaveBeenCalledTimes(1);
    });
  });
});
