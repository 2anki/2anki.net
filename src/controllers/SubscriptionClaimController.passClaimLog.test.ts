import { inspect } from 'node:util';
import { vi } from 'vitest';
import type { Request, Response } from 'express';

const send = vi.hoisted(() => vi.fn());

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { SubscriptionClaimController } from './SubscriptionClaimController';
import { ClaimPassUseCase } from '../usecases/passes/ClaimPassUseCase';
import { CLAIM_INITIATE_MESSAGE } from '../usecases/subscriptions/ClaimSubscriptionUseCase';
import { InMemoryAnonymousPassRepository } from '../data_layer/AnonymousPassRepository';
import type { IPassClaimTokensRepository } from '../data_layer/PassClaimTokensRepository';
import type { ISubscriptionClaimAuditRepository } from '../data_layer/SubscriptionClaimAuditRepository';
import { EmailService } from '../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../services/EmailService/constants';
import { emailHash } from '../lib/emailHash';

process.env.THE_HASHING_SECRET = 'test-secret-for-jest';

const BUYER_ADDRESS = 'someone@example.test';
const BUYER_CUSTOMER = 'cus_test123';

function sendGridRefusal() {
  return Object.assign(new Error('Bad Request'), {
    code: 400,
    response: {
      body: {
        errors: [
          {
            message: `Invalid recipient ${BUYER_ADDRESS} for ${BUYER_CUSTOMER}`,
          },
        ],
      },
    },
  });
}

function uniqueViolation() {
  return Object.assign(
    new Error(
      `insert into "pass_claim_tokens" values ('${BUYER_ADDRESS}', '${BUYER_CUSTOMER}') - duplicate key value violates unique constraint`
    ),
    {
      code: '23505',
      detail: `Key (email)=(${BUYER_ADDRESS}) already exists.`,
      parameters: [BUYER_ADDRESS, BUYER_CUSTOMER],
    }
  );
}

function tokensRepo(
  insert: IPassClaimTokensRepository['insert']
): IPassClaimTokensRepository {
  return {
    insert,
    findByTokenHash: vi.fn().mockResolvedValue(null),
    markConsumed: vi.fn().mockResolvedValue(undefined),
    countRecentByUser: vi.fn().mockResolvedValue(0),
  };
}

function auditRepo(): ISubscriptionClaimAuditRepository {
  return {
    insert: vi.fn().mockResolvedValue({}),
    countRecentByIp: vi.fn().mockResolvedValue(0),
  } as unknown as ISubscriptionClaimAuditRepository;
}

async function controllerWithPass(
  insertToken: IPassClaimTokensRepository['insert']
) {
  const anonRepo = new InMemoryAnonymousPassRepository();
  await anonRepo.insert({
    stripeSessionId: 'cs_1',
    kind: '7d',
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    paymentIntentId: 'pi_1',
    buyerEmailHash: emailHash(BUYER_ADDRESS),
  });
  const claimPass = new ClaimPassUseCase(
    anonRepo,
    tokensRepo(insertToken),
    auditRepo(),
    new EmailService('test-key', DEFAULT_SENDER),
    { checkout: { sessions: { retrieve: vi.fn() } } } as never,
    'https://2anki.net'
  );
  return new SubscriptionClaimController(
    {
      execute: vi.fn().mockResolvedValue({ message: CLAIM_INITIATE_MESSAGE }),
    } as never,
    { execute: vi.fn() } as never,
    claimPass,
    { execute: vi.fn() } as never
  );
}

function buildRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    locals: { owner: 42 },
  } as unknown as Response;
}

function buildReq(): Request {
  return {
    body: { email: BUYER_ADDRESS },
    headers: {},
    ip: '127.0.0.1',
  } as unknown as Request;
}

describe('SubscriptionClaimController.initiate pass claim failure log', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  let warnLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnLog = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [
      'SendGrid refuses the claim confirmation email',
      () => {
        send.mockRejectedValue(sendGridRefusal());
        return vi.fn().mockResolvedValue({ id: 1 });
      },
      'Bad Request',
    ],
    [
      'the claim token cannot be stored',
      () => vi.fn().mockRejectedValue(uniqueViolation()),
      '23505',
    ],
  ])(
    'keeps the buyer address and customer id out of the log when %s',
    async (_case, failClaim, debugDetail) => {
      const controller = await controllerWithPass(failClaim());
      const res = buildRes();

      await controller.initiate(buildReq(), res);

      const logged = inspect([errorLog.mock.calls, warnLog.mock.calls], {
        depth: 20,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: CLAIM_INITIATE_MESSAGE,
      });
      expect(logged).toContain('pass.claim.initiate_failed');
      expect(logged).toContain(debugDetail);
      expect(logged).not.toContain(BUYER_ADDRESS);
      expect(logged).not.toContain(BUYER_CUSTOMER);
    }
  );
});
