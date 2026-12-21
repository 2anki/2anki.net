import { vi, type Mock, type Mocked } from 'vitest';

const sgSend = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: sgSend };
  return { ...sgMailMock, default: sgMailMock };
});

import { SendAbandonedCheckoutRecoveryOnExpiryUseCase } from './SendAbandonedCheckoutRecoveryOnExpiryUseCase';
import {
  InMemoryAbandonedCheckoutRecoveryRepository,
  type IAbandonedCheckoutRecoveryRepository,
} from '../../data_layer/AbandonedCheckoutRecoveryRepository';
import { InMemorySuppressionEventsRepository } from '../../data_layer/SuppressionEventsRepository';
import { InMemoryUserPassRepository } from '../../data_layer/UserPassRepository';
import {
  EmailService,
  type IEmailService,
} from '../../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../../services/EmailService/constants';
import { emailHash } from '../../lib/emailHash';
import type { EventsSink } from '../../services/events/EventsSink';

vi.mock('../../lib/misc/hashToken', () => ({
  default: (s: string) => `hashed:${s}`,
}));

function makeEventsSink(): Mocked<Pick<EventsSink, 'record'>> {
  return { record: vi.fn() };
}

function makeRepo(
  claimed = true,
  optedOut = false,
  alreadyPaying = false,
  recentlySent = false
): Mocked<IAbandonedCheckoutRecoveryRepository> {
  return {
    claimSession: vi.fn().mockResolvedValue(claimed),
    releaseSession: vi.fn().mockResolvedValue(undefined),
    recordEmailSend: vi.fn().mockResolvedValue(undefined),
    isMarketingOptedOut: vi.fn().mockResolvedValue(optedOut),
    hasLifetimeOrActiveSubscription: vi.fn().mockResolvedValue(alreadyPaying),
    hasSendSince: vi.fn().mockResolvedValue(recentlySent),
    getRecoveryByToken: vi.fn().mockResolvedValue(null),
  };
}

function makeEmailService(): Mocked<IEmailService> {
  return {
    sendConversionEmail: vi.fn(),
    sendConversionLinkEmail: vi.fn(),
    sendContactEmail: vi.fn(),
    sendSubscriptionCancelledEmail: vi.fn(),
    sendSubscriptionScheduledCancellationEmail: vi.fn(),
    sendSubscriptionResumingSoonEmail: vi.fn().mockResolvedValue(undefined),
    sendMagicLinkEmail: vi.fn(),
    sendInactivityWarningEmail: vi.fn(),
    sendAbandonedCheckoutRecoveryEmail: vi
      .fn()
      .mockResolvedValue({ suppressed: false }),
    sendPassEndingEmail: vi.fn().mockResolvedValue(undefined),
    sendSemesterPassEndingEmail: vi.fn().mockResolvedValue(undefined),
    sendSemesterRenewalEmail: vi.fn().mockResolvedValue(undefined),
    sendParserCanaryAlert: vi.fn().mockResolvedValue(undefined),
    sendAiSpendAlertEmail: vi.fn().mockResolvedValue(undefined),
    sendOpsAlertEmail: vi.fn().mockResolvedValue(undefined),
    sendNotionReconnectEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendPassClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendAnonymousPassClaimEmail: vi.fn().mockResolvedValue(undefined),
    sendContactConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionRecoveryEmail: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailNotice: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailFollowUp: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: vi.fn().mockResolvedValue(false),
    sendEmailChangeConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendEmailChangeNotificationEmail: vi.fn().mockResolvedValue(undefined),
    sendLowRatingFeedbackEmail: vi.fn().mockResolvedValue(undefined),
  };
}

describe('SendAbandonedCheckoutRecoveryOnExpiryUseCase', () => {
  it('sends email and claims row when insert wins', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_abc123', 'alice@example.com');

    expect(repo.claimSession).toHaveBeenCalledWith(
      'cs_test_abc123',
      'alice@example.com',
      expect.any(String),
      null
    );
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).toHaveBeenCalledWith('alice@example.com', expect.any(String));
  });

  it('passes recovery details through to claimSession when provided', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );
    const recovery = {
      url: 'https://buy.stripe.com/r/live_abc',
      expiresAt: new Date('2026-07-05T00:00:00Z'),
    };

    await useCase.execute('cs_with_recovery', 'alice@example.com', recovery);

    expect(repo.claimSession).toHaveBeenCalledWith(
      'cs_with_recovery',
      'alice@example.com',
      expect.any(String),
      recovery
    );
  });

  it('logs recovery URL presence without logging the URL itself', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_log_check', 'alice@example.com', {
      url: 'https://buy.stripe.com/r/live_secret',
      expiresAt: null,
    });

    expect(infoSpy).toHaveBeenCalledWith(
      'checkout.session.expired.recovery_url',
      {
        present: true,
        session_id_hash: 'hashed:cs_log_check',
      }
    );
    const logged = infoSpy.mock.calls.map((c) => JSON.stringify(c)).join('\n');
    expect(logged).not.toContain('live_secret');
    infoSpy.mockRestore();
  });

  it('logs recovery URL absence when Stripe omitted it', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_no_recovery', 'alice@example.com');

    expect(infoSpy).toHaveBeenCalledWith(
      'checkout.session.expired.recovery_url',
      {
        present: false,
        session_id_hash: 'hashed:cs_no_recovery',
      }
    );
    infoSpy.mockRestore();
  });

  it('passes a non-empty token to the email service', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_tok', 'alice@example.com');

    const [, token] =
      emailService.sendAbandonedCheckoutRecoveryEmail.mock.calls[0];
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
  });

  it('passes the same token to claimSession and the email service', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_same_tok', 'alice@example.com');

    const claimToken = (repo.claimSession as Mock).mock.calls[0][2];
    const [, emailToken] =
      emailService.sendAbandonedCheckoutRecoveryEmail.mock.calls[0];
    expect(claimToken).toBe(emailToken);
  });

  it('does not send email when insert is a no-op (duplicate)', async () => {
    const repo = makeRepo(false);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_abc123', 'alice@example.com');

    expect(repo.claimSession).toHaveBeenCalledWith(
      'cs_test_abc123',
      'alice@example.com',
      expect.any(String),
      null
    );
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).not.toHaveBeenCalled();
  });

  it('does not send email when the user has opted out of marketing', async () => {
    const repo = makeRepo(true, true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_opted_out', 'optout@example.com');

    expect(repo.isMarketingOptedOut).toHaveBeenCalledWith('optout@example.com');
    expect(repo.claimSession).not.toHaveBeenCalled();
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).not.toHaveBeenCalled();
  });

  it('does not send when the recipient has lifetime or an active subscription', async () => {
    const repo = makeRepo(true, false, true);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_lifetime', 'lifetime@example.com');

    expect(repo.hasLifetimeOrActiveSubscription).toHaveBeenCalledWith(
      'lifetime@example.com'
    );
    expect(repo.claimSession).not.toHaveBeenCalled();
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).not.toHaveBeenCalled();
    expect(eventsSink.record).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      'checkout.session.expired.already_paying',
      { session_id_hash: 'hashed:cs_lifetime' }
    );
    infoSpy.mockRestore();
  });

  it('does not send when a recovery email already went to the address recently', async () => {
    const repo = makeRepo(true, false, false, true);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_second_session', 'alice@example.com');

    expect(repo.claimSession).not.toHaveBeenCalled();
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).not.toHaveBeenCalled();
    expect(eventsSink.record).not.toHaveBeenCalled();
  });

  it('checks recent sends against a cutoff 7 days back', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-20T12:00:00Z'));
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_window', 'alice@example.com');

    expect(repo.hasSendSince).toHaveBeenCalledWith(
      'alice@example.com',
      new Date('2026-07-13T12:00:00Z')
    );
    vi.useRealTimers();
  });

  it('skips with warn log when email is missing', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_no_email', null);

    expect(repo.claimSession).not.toHaveBeenCalled();
    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'checkout.session.expired.no_email',
      expect.objectContaining({ session_id_hash: expect.any(String) })
    );
    warnSpy.mockRestore();
  });

  it('idempotent — second execution with same session does not double-send', async () => {
    const claimCalls: boolean[] = [true, false];
    const repo: Mocked<IAbandonedCheckoutRecoveryRepository> = {
      claimSession: vi.fn().mockImplementation(() => {
        return Promise.resolve(claimCalls.shift() ?? false);
      }),
      releaseSession: vi.fn().mockResolvedValue(undefined),
      recordEmailSend: vi.fn().mockResolvedValue(undefined),
      isMarketingOptedOut: vi.fn().mockResolvedValue(false),
      hasLifetimeOrActiveSubscription: vi.fn().mockResolvedValue(false),
      hasSendSince: vi.fn().mockResolvedValue(false),
      getRecoveryByToken: vi.fn().mockResolvedValue(null),
    };
    const emailService = makeEmailService();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_test_dup', 'bob@example.com');
    await useCase.execute('cs_test_dup', 'bob@example.com');

    expect(
      emailService.sendAbandonedCheckoutRecoveryEmail
    ).toHaveBeenCalledTimes(1);
  });

  it('emits email_batch_sent with campaign=abandoned_checkout and count 1 on a real send', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_test_event', 'alice@example.com');

    expect(eventsSink.record).toHaveBeenCalledWith({
      name: 'email_batch_sent',
      props: { campaign: 'abandoned_checkout', count: 1, server_marker: true },
    });
  });

  it('does not emit when the user opted out of marketing', async () => {
    const repo = makeRepo(true, true);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_opted_out', 'optout@example.com');

    expect(eventsSink.record).not.toHaveBeenCalled();
  });

  it('does not emit when the email is missing', async () => {
    const repo = makeRepo(true);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_test_no_email', null);

    expect(eventsSink.record).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('does not emit when the claim is a no-op duplicate', async () => {
    const repo = makeRepo(false);
    const emailService = makeEmailService();
    const eventsSink = makeEventsSink();
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_test_dup_event', 'alice@example.com');

    expect(eventsSink.record).not.toHaveBeenCalled();
  });
});

describe('SendAbandonedCheckoutRecoveryOnExpiryUseCase: suppressed addresses', () => {
  let repo: InMemoryAbandonedCheckoutRecoveryRepository;
  let suppressions: InMemorySuppressionEventsRepository;
  let emailService: EmailService;

  beforeEach(() => {
    sgSend.mockClear();
    repo = new InMemoryAbandonedCheckoutRecoveryRepository();
    suppressions = new InMemorySuppressionEventsRepository();
    emailService = new EmailService('test-key', DEFAULT_SENDER, (email) =>
      suppressions.isSuppressed(emailHash(email))
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function suppress(email: string): Promise<void> {
    await suppressions.record({
      emailHash: emailHash(email),
      eventType: 'spamreport',
      sgEventId: `sg-${email}`,
      eventAt: new Date('2026-12-01T00:00:00.000Z'),
    });
  }

  it('does not send the recovery email to a suppressed address', async () => {
    await suppress('gone@example.com');
    const eventsSink = makeEventsSink();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService,
      eventsSink
    );

    await useCase.execute('cs_suppressed', 'gone@example.com');

    expect(sgSend).not.toHaveBeenCalled();
    expect(eventsSink.record).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith(
      'checkout.session.expired.suppressed',
      { session_id_hash: expect.any(String) }
    );
  });

  it('releases the claim on a skipped session so the send log holds only sent mail', async () => {
    await suppress('gone@example.com');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_suppressed', 'gone@example.com');

    expect([...repo.getClaimedSessions()]).toEqual([]);
    expect(repo.getTokenForSession('cs_suppressed')).toBeUndefined();
  });

  it('sends to an address that is not suppressed and keeps its claim', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      emailService
    );

    await useCase.execute('cs_ok', 'buyer@example.com');

    expect(sgSend).toHaveBeenCalledTimes(1);
    expect((sgSend.mock.calls[0][0] as { to: string }).to).toBe(
      'buyer@example.com'
    );
    expect([...repo.getClaimedSessions()]).toEqual(['cs_ok']);
  });
});

describe('SendAbandonedCheckoutRecoveryOnExpiryUseCase: signed-in pass holders', () => {
  const NOW = new Date('2026-12-21T12:00:00.000Z');
  const HOUR_MS = 60 * 60 * 1000;
  const ACCOUNT_EMAIL = 'holder@example.com';
  const markedPassCheckout = {
    pass_kind: '7d',
    user_id: '42',
    pass_buyer_authenticated: '1',
  };

  let repo: InMemoryAbandonedCheckoutRecoveryRepository;
  let passes: InMemoryUserPassRepository;
  let users: { getById: Mock };
  let useCase: SendAbandonedCheckoutRecoveryOnExpiryUseCase;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sgSend.mockClear();
    repo = new InMemoryAbandonedCheckoutRecoveryRepository();
    passes = new InMemoryUserPassRepository();
    users = {
      getById: vi.fn(async (id: string) =>
        id === '42' ? { id: 42, email: ACCOUNT_EMAIL } : undefined
      ),
    };
    useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      new EmailService('test-key', DEFAULT_SENDER, async () => false),
      undefined,
      { users, passes }
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function seedPass(expiresAt: Date, paymentIntentId = 'pi_holder') {
    passes.seed({
      user_id: 42,
      kind: '7d',
      expires_at: expiresAt,
      stripe_payment_intent_id: paymentIntentId,
    });
  }

  function sentTo(): string[] {
    return sgSend.mock.calls.map((call) => (call[0] as { to: string }).to);
  }

  it('does not send the recovery email to a signed-in buyer who holds an active pass', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));

    await useCase.execute('cs_holder', ACCOUNT_EMAIL, null, markedPassCheckout);

    expect(sentTo()).toEqual([]);
    expect([...repo.getClaimedSessions()]).toEqual([]);
    expect(console.info).toHaveBeenCalledWith(
      'checkout.session.expired.active_pass',
      { session_id_hash: expect.any(String) }
    );
  });

  it('reports the active pass as the reason the recovery email was skipped', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));

    const outcome = await useCase.execute(
      'cs_holder',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(outcome).toEqual({ recovery: 'skipped', skipReason: 'active_pass' });
  });

  it('matches the account email after trimming and lowercasing the recipient', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));

    await useCase.execute(
      'cs_holder_case',
      '  Holder@Example.COM ',
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([]);
  });

  it.each<[string, Record<string, string> | null]>([
    ['the session has no metadata', null],
    [
      'the session is unmarked (legacy or connector claim)',
      { pass_kind: '7d', user_id: '42' },
    ],
    [
      'the marker is not exactly "1"',
      { ...markedPassCheckout, pass_buyer_authenticated: 'true' },
    ],
    ['the session is anonymous', { pass_kind: '24h', pass_anonymous: '1' }],
    [
      'the session is a subscription checkout',
      {
        plan: 'unlimited',
        interval: 'month',
        user_id: '42',
        pass_buyer_authenticated: '1',
      },
    ],
    [
      'the session is a credit pack',
      { credit_pack: '1', user_id: '42', pass_buyer_authenticated: '1' },
    ],
    [
      'the marked session has no user id',
      { pass_kind: '7d', pass_buyer_authenticated: '1' },
    ],
    ['the user id is not numeric', { ...markedPassCheckout, user_id: '42abc' }],
    ['the user id names no account', { ...markedPassCheckout, user_id: '7' }],
  ])(
    'still sends to an active pass holder when %s',
    async (_label, metadata) => {
      seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));

      await useCase.execute('cs_other', ACCOUNT_EMAIL, null, metadata);

      expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
    }
  );

  it('still sends when the recipient email differs from the account email', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));

    await useCase.execute(
      'cs_other_email',
      'someone-else@example.com',
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual(['someone-else@example.com']);
  });

  it('still sends when the account holds no pass', async () => {
    await useCase.execute(
      'cs_no_pass',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
  });

  it('still sends when the pass has expired', async () => {
    seedPass(new Date(NOW.getTime() - HOUR_MS));

    await useCase.execute(
      'cs_expired_pass',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
  });

  it('still sends when the pass was refunded', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS), 'pi_refunded');
    await passes.endByPaymentIntentId('pi_refunded', NOW);

    await useCase.execute(
      'cs_refunded_pass',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
  });

  it('fails open and logs without the email when the account lookup throws', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));
    users.getById.mockRejectedValueOnce(new TypeError('connection reset'));

    await useCase.execute(
      'cs_lookup_error',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
    expect(console.warn).toHaveBeenCalledWith(
      'checkout.session.expired.pass_holder_lookup_failed',
      { session_id_hash: expect.any(String), error: 'TypeError' }
    );
  });

  function seedSemesterPass(expiresAt: Date) {
    passes.seed({
      user_id: 42,
      kind: '120d',
      expires_at: expiresAt,
      stripe_payment_intent_id: 'pi_semester',
    });
  }

  const semesterCheckout = { ...markedPassCheckout, pass_kind: '120d' };

  it('still sends when a semester holder in the renewal window abandons a renewal', async () => {
    seedSemesterPass(new Date(NOW.getTime() + 5 * 24 * HOUR_MS));

    await useCase.execute(
      'cs_semester_renewal',
      ACCOUNT_EMAIL,
      null,
      semesterCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
  });

  it('does not send when a semester holder outside the renewal window abandons another semester pass', async () => {
    seedSemesterPass(new Date(NOW.getTime() + 30 * 24 * HOUR_MS));

    await useCase.execute(
      'cs_semester_early',
      ACCOUNT_EMAIL,
      null,
      semesterCheckout
    );

    expect(sentTo()).toEqual([]);
  });

  it('does not send when a semester holder in the renewal window abandons a shorter pass', async () => {
    seedSemesterPass(new Date(NOW.getTime() + 5 * 24 * HOUR_MS));

    await useCase.execute(
      'cs_semester_short',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([]);
  });

  it('does not send a semester renewal reminder when another non-semester pass is also active', async () => {
    seedSemesterPass(new Date(NOW.getTime() + 5 * 24 * HOUR_MS));
    seedPass(new Date(NOW.getTime() + 2 * 24 * HOUR_MS));

    await useCase.execute(
      'cs_semester_mixed',
      ACCOUNT_EMAIL,
      null,
      semesterCheckout
    );

    expect(sentTo()).toEqual([]);
  });

  it('still sends when no pass-holder lookup is wired', async () => {
    seedPass(new Date(NOW.getTime() + 24 * HOUR_MS));
    const unwired = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      repo,
      new EmailService('test-key', DEFAULT_SENDER, async () => false)
    );

    await unwired.execute(
      'cs_unwired',
      ACCOUNT_EMAIL,
      null,
      markedPassCheckout
    );

    expect(sentTo()).toEqual([ACCOUNT_EMAIL]);
  });
});

describe('SendAbandonedCheckoutRecoveryOnExpiryUseCase: reported outcome', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a sent recovery email', async () => {
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      makeRepo(true),
      makeEmailService()
    );

    const outcome = await useCase.execute('cs_sent', 'alice@example.com');

    expect(outcome).toEqual({ recovery: 'sent' });
  });

  it.each<[string, Parameters<typeof makeRepo>, string]>([
    ['the claim was already taken', [false], 'already_claimed'],
    ['the address opted out of marketing', [true, true], 'opted_out'],
    ['the address already pays', [true, false, true], 'already_paying'],
    [
      'a recovery email went out recently',
      [true, false, false, true],
      'recently_sent',
    ],
  ])('reports a skip when %s', async (_label, repoFlags, skipReason) => {
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      makeRepo(...repoFlags),
      makeEmailService()
    );

    const outcome = await useCase.execute('cs_skip', 'alice@example.com');

    expect(outcome).toEqual({ recovery: 'skipped', skipReason });
  });

  it('reports a skip when the session has no email', async () => {
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      makeRepo(true),
      makeEmailService()
    );

    const outcome = await useCase.execute('cs_no_email', null);

    expect(outcome).toEqual({ recovery: 'skipped', skipReason: 'no_email' });
  });

  it('reports a skip when the address is suppressed', async () => {
    const emailService = makeEmailService();
    emailService.sendAbandonedCheckoutRecoveryEmail.mockResolvedValue({
      suppressed: true,
    });
    const useCase = new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      makeRepo(true),
      emailService
    );

    const outcome = await useCase.execute('cs_suppressed', 'gone@example.com');

    expect(outcome).toEqual({ recovery: 'skipped', skipReason: 'suppressed' });
  });
});
