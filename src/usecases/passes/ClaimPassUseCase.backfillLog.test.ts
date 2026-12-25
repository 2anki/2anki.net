import { vi } from 'vitest';
import { ClaimPassUseCase } from './ClaimPassUseCase';
import { InMemoryAnonymousPassRepository } from '../../data_layer/AnonymousPassRepository';
import type { IPassClaimTokensRepository } from '../../data_layer/PassClaimTokensRepository';
import type { ISubscriptionClaimAuditRepository } from '../../data_layer/SubscriptionClaimAuditRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';
import { emailHash } from '../../lib/emailHash';

process.env.THE_HASHING_SECRET = 'test-secret-for-jest';

const FUTURE = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
const SESSION_ID = 'cs_live_a1B2c3D4e5F6g7H8i9J0kLmNoPqRsTuV';
const CUSTOMER_ID = 'cus_AbCdEfGh123456';

describe('ClaimPassUseCase legacy backfill failure log', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the Stripe session and customer ids out of pass.claim.backfill_failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const anonRepo = new InMemoryAnonymousPassRepository();
    await anonRepo.insert({
      stripeSessionId: SESSION_ID,
      kind: '7d',
      expiresAt: FUTURE,
      paymentIntentId: 'pi_l',
    });
    const stripe = {
      checkout: {
        sessions: {
          retrieve: vi
            .fn()
            .mockRejectedValue(
              new Error(
                `No such checkout.session: '${SESSION_ID}' for customer ${CUSTOMER_ID}`
              )
            ),
        },
      },
    } as never;
    const tokensRepo: IPassClaimTokensRepository = {
      insert: vi.fn().mockResolvedValue({ id: 1 }),
      findByTokenHash: vi.fn().mockResolvedValue(null),
      markConsumed: vi.fn().mockResolvedValue(undefined),
      countRecentByUser: vi.fn().mockResolvedValue(0),
    };
    const auditRepo = {
      insert: vi.fn().mockResolvedValue({}),
      countRecentByIp: vi.fn().mockResolvedValue(0),
    } as unknown as ISubscriptionClaimAuditRepository;
    const emailService = {
      sendPassClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    } as unknown as IEmailService;
    const useCase = new ClaimPassUseCase(
      anonRepo,
      tokensRepo,
      auditRepo,
      emailService,
      stripe
    );

    await useCase.execute({
      userId: 42,
      submittedEmail: 'buyer@example.com',
      ipHash: 'ip-hash',
      emailHash: emailHash('buyer@example.com'),
    });

    const backfillCall = warn.mock.calls.find(
      ([label]) => label === 'pass.claim.backfill_failed'
    );
    expect(backfillCall).toBeDefined();
    const logged = JSON.stringify(backfillCall);
    expect(logged).not.toContain(SESSION_ID);
    expect(logged).not.toContain(CUSTOMER_ID);
    expect(logged).toContain('No such checkout.session');
  });
});
