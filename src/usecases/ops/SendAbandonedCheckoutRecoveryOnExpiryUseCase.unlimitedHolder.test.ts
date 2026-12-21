import { vi, type Mock } from 'vitest';

const sgSend = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: sgSend };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../../lib/misc/hashToken', () => ({
  default: (s: string) => `hashed:${s}`,
}));

import { SendAbandonedCheckoutRecoveryOnExpiryUseCase } from './SendAbandonedCheckoutRecoveryOnExpiryUseCase';
import { InMemoryAbandonedCheckoutRecoveryRepository } from '../../data_layer/AbandonedCheckoutRecoveryRepository';
import { InMemoryUserPassRepository } from '../../data_layer/UserPassRepository';
import { EmailService } from '../../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../../services/EmailService/constants';

describe('SendAbandonedCheckoutRecoveryOnExpiryUseCase: marked session, account later got unlimited', () => {
  const NOW = new Date('2026-12-21T12:00:00.000Z');
  const DAY_MS = 24 * 60 * 60 * 1000;
  const ACCOUNT_EMAIL = 'holder@example.com';
  const markedPassCheckout = {
    pass_kind: '7d',
    user_id: '42',
    pass_buyer_authenticated: '1',
  };

  let passes: InMemoryUserPassRepository;
  let users: { getById: Mock };
  let useCase: SendAbandonedCheckoutRecoveryOnExpiryUseCase;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sgSend.mockClear();
    passes = new InMemoryUserPassRepository();
    users = {
      getById: vi.fn(async (id: string) =>
        id === '42' ? { id: 42, email: ACCOUNT_EMAIL } : undefined
      ),
    };
    useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      new InMemoryAbandonedCheckoutRecoveryRepository(),
      new EmailService('test-key', DEFAULT_SENDER, async () => false),
      undefined,
      { users, passes }
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function sentTo(): string[] {
    return sgSend.mock.calls.map((call) => (call[0] as { to: string }).to);
  }

  it.each([
    ['a Stripe-billed', 'pi_unlimited'],
    ['an Apple-billed', 'apple:2000000000000001'],
  ])(
    'does not send when the account holds %s unlimited pass',
    async (_label, paymentIntentId) => {
      passes.seed({
        user_id: 42,
        kind: 'unlimited',
        expires_at: new Date(NOW.getTime() + 365 * DAY_MS),
        stripe_payment_intent_id: paymentIntentId,
      });

      await useCase.execute(
        'cs_unlimited',
        ACCOUNT_EMAIL,
        null,
        markedPassCheckout
      );

      expect(sentTo()).toEqual([]);
    }
  );

  it('fails open and logs without the email when the active-passes lookup throws', async () => {
    passes.seed({
      user_id: 42,
      kind: '120d',
      expires_at: new Date(NOW.getTime() + 5 * DAY_MS),
      stripe_payment_intent_id: 'pi_semester',
    });
    vi.spyOn(passes, 'findActivePasses').mockRejectedValue(
      new TypeError('db down')
    );

    await useCase.execute('cs_lookup_fails', ACCOUNT_EMAIL, null, {
      ...markedPassCheckout,
      pass_kind: '120d',
    });

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
    expect(console.warn).toHaveBeenCalledWith(
      'checkout.session.expired.pass_holder_lookup_failed',
      { session_id_hash: 'hashed:cs_lookup_fails', error: 'TypeError' }
    );
  });
});
