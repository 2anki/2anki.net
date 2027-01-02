import { vi, type Mock, type MockedFunction } from 'vitest';
import express from 'express';
import { inspect } from 'node:util';
import Stripe from 'stripe';
import type StripeTypes from 'stripe';

import { StripeController } from './StripeController';

vi.mock('../../services/SubscriptionService', () => ({
  __esModule: true,
  default: { getUserActiveSubscriptions: vi.fn() },
}));

import SubscriptionService from '../../services/SubscriptionService';
import type UsersService from '../../services/UsersService';
import type { UserWithOwner } from '../../services/AuthenticationService';
import type { PersistStripeSessionUseCase } from '../../usecases/checkout/PersistStripeSessionUseCase';
import type { IUserPassRepository } from '../../data_layer/UserPassRepository';
import type Subscriptions from '../../data_layer/public/Subscriptions';
import type { SubscriptionsId } from '../../data_layer/public/Subscriptions';
import type { UsersId } from '../../data_layer/public/Users';

const mockedGetActiveSubscriptions =
  SubscriptionService.getUserActiveSubscriptions as MockedFunction<
    typeof SubscriptionService.getUserActiveSubscriptions
  >;

function buildUser(overrides: Partial<UserWithOwner> = {}): UserWithOwner {
  return {
    id: 1 as UsersId,
    name: 'Test',
    email: 'test@example.com',
    password: '',
    disposable_email: false,
    created_at: null,
    updated_at: null,
    reset_token: null,
    reset_token_expires_at: null,
    reset_token_used_at: null,
    signup_attribution: null,
    patreon: false,
    ankify_access: false,
    developer_access: false,
    last_login_at: null,
    hosted_anki_requested_at: null,
    signup_origin: null,
    ankify_welcome_seen: false,
    card_options: null,
    theme: null,
    language: null,
    anki_web_acknowledged_at: null,
    onboarded_at: null,
    email_verified: false,
    ai_template_generate_count: 0,
    ai_template_modify_count: 0,
    cards_used_this_month: 0,
    cards_month_started_at: new Date(0),
    pdf_prints_this_month: 0,
    prints_month_started_at: new Date(0),
    signup_country: null,
    chat_consent_at: null,
    stripe_customer_id: null,
    ai_provider: null,
    chat_consent_provider: null,
    owner: 1,
    ...overrides,
  };
}

function buildSubscription(
  overrides: Partial<Subscriptions> = {}
): Subscriptions {
  return {
    id: 1 as SubscriptionsId,
    email: 'test@example.com',
    active: true,
    payload: {},
    created_at: null,
    updated_at: null,
    linked_email: null,
    stripe_product_id: null,
    ...overrides,
  };
}

type SessionCustomerDetails = NonNullable<
  StripeTypes.Checkout.Session['customer_details']
>;

function buildSession(
  customerEmail: string | null,
  metadataUserId?: string
): Pick<StripeTypes.Checkout.Session, 'customer_details' | 'metadata'> {
  return {
    customer_details:
      customerEmail == null
        ? null
        : ({ email: customerEmail } as SessionCustomerDetails),
    metadata: metadataUserId == null ? null : { user_id: metadataUserId },
  };
}

function mockRequest(query: Record<string, string> = {}): express.Request {
  return { query } as unknown as express.Request;
}

function mockResponse(): express.Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    locals: { owner: 1 },
  } as unknown as express.Response;
}

interface ControllerHarness {
  controller: StripeController;
  usersService: { getUserById: Mock };
  persistStripeSessionUseCase: { execute: Mock };
  userPassRepository: { findActive: Mock };
}

function buildController(): ControllerHarness {
  const usersService = {
    getUserById: vi.fn(),
  };
  const persistStripeSessionUseCase = {
    execute: vi.fn(),
  };
  const userPassRepository = {
    findActive: vi.fn().mockResolvedValue(null),
  };
  const controller = new StripeController(
    usersService as unknown as UsersService,
    persistStripeSessionUseCase as unknown as PersistStripeSessionUseCase,
    userPassRepository as unknown as IUserPassRepository
  );
  return {
    controller,
    usersService,
    persistStripeSessionUseCase,
    userPassRepository,
  };
}

describe('StripeController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('checkSubscriptionStatus', () => {
    it('returns hasActiveSubscription true when session_id is provided and the use case reports paid', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(buildUser());
      mockedGetActiveSubscriptions.mockResolvedValue([]);
      h.persistStripeSessionUseCase.execute.mockResolvedValue(true);

      const req = mockRequest({ session_id: 'cs_test_123' });
      const res = mockResponse();

      await h.controller.checkSubscriptionStatus(req, res);

      expect(h.persistStripeSessionUseCase.execute).toHaveBeenCalledWith(
        'cs_test_123',
        1
      );
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ hasActiveSubscription: true })
      );
    });

    it('returns hasActiveSubscription true when the user holds an active pass', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(
        buildUser({ patreon: false })
      );
      mockedGetActiveSubscriptions.mockResolvedValue([]);
      h.userPassRepository.findActive.mockResolvedValue({
        id: 1,
        user_id: 1,
        kind: 'unlimited',
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
        stripe_payment_intent_id: 'apple:tx_1',
      });

      const req = mockRequest();
      const res = mockResponse();

      await h.controller.checkSubscriptionStatus(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ hasActiveSubscription: true })
      );
    });

    it('returns hasActiveSubscription true when user has patreon flag', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(
        buildUser({ patreon: true })
      );
      mockedGetActiveSubscriptions.mockResolvedValue([]);

      const req = mockRequest();
      const res = mockResponse();

      await h.controller.checkSubscriptionStatus(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ hasActiveSubscription: true })
      );
    });

    it('returns hasActiveSubscription true when DB has active subscription', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(buildUser());
      mockedGetActiveSubscriptions.mockResolvedValue([buildSubscription()]);

      const req = mockRequest();
      const res = mockResponse();

      await h.controller.checkSubscriptionStatus(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ hasActiveSubscription: true })
      );
    });

    it('looks the user up by the owner the authentication middleware set', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(buildUser());
      mockedGetActiveSubscriptions.mockResolvedValue([]);

      await h.controller.checkSubscriptionStatus(mockRequest(), mockResponse());

      expect(h.usersService.getUserById).toHaveBeenCalledWith('1');
    });

    it('answers 404 when the account behind the session no longer exists', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(undefined);

      const res = mockResponse();
      await h.controller.checkSubscriptionStatus(mockRequest(), res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ message: 'User not found' });
      expect(mockedGetActiveSubscriptions).not.toHaveBeenCalled();
    });

    it('returns hasActiveSubscription false when no subscription found anywhere', async () => {
      const h = buildController();
      h.usersService.getUserById.mockResolvedValue(buildUser());
      mockedGetActiveSubscriptions.mockResolvedValue([]);

      const req = mockRequest();
      const res = mockResponse();

      await h.controller.checkSubscriptionStatus(req, res);

      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ hasActiveSubscription: false })
      );
    });
  });

  it('keeps the checkout session id out of the failure log', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = buildController();
    h.usersService.getUserById.mockResolvedValue(buildUser());
    mockedGetActiveSubscriptions.mockResolvedValue([]);
    h.persistStripeSessionUseCase.execute.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        message: "No such checkout.session: 'cs_test_SecretTest123abc'",
        type: 'invalid_request_error',
        code: 'resource_missing',
        statusCode: 404,
      })
    );
    const res = mockResponse();

    try {
      await h.controller.checkSubscriptionStatus(
        mockRequest({ session_id: 'cs_test_SecretTest123abc' }),
        res
      );

      const logged = errorSpy.mock.calls
        .map((args) => inspect(args, { depth: null }))
        .join('\n');
      expect(res.status).toHaveBeenCalledWith(500);
      expect(logged).toContain('resource_missing');
      expect(logged).not.toContain('cs_test_SecretTest123abc');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
