import { vi } from 'vitest';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { CampaignSendResult, EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';

const TO = 'reader@example.com';

function serviceWithOptOut(optedOut: boolean) {
  return new EmailService(
    'test-key',
    DEFAULT_SENDER,
    async () => false,
    async () => null,
    async () => optedOut
  );
}

const SENDS: Array<
  [string, (service: EmailService) => Promise<CampaignSendResult>]
> = [
  ['day-three', (s) => s.sendReEngagementEmail(TO, 'Reader', 'tok-1')],
  [
    'abandoned checkout',
    (s) => s.sendAbandonedCheckoutRecoveryEmail(TO, 'tok-1'),
  ],
];

describe('campaign send result for an opted-out address', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(SENDS)(
    'reports the %s email as not sent so the caller releases its claim',
    async (_label, sendCampaign) => {
      const result = await sendCampaign(serviceWithOptOut(true));

      expect(result).toEqual({ suppressed: true });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each(SENDS)(
    'reports the %s email as sent when the address has not opted out',
    async (_label, sendCampaign) => {
      const result = await sendCampaign(serviceWithOptOut(false));

      expect(result).toEqual({ suppressed: false });
      expect(send).toHaveBeenCalledTimes(1);
    }
  );
});
