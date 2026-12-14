import express from 'express';
import {
  adClickEventProps,
  pickAdClickMetadata,
} from '../lib/attribution/adClick';
import {
  ORDER_SOURCE_PROP,
  ORDER_SOURCE_STRIPE_WEBHOOK,
} from '../lib/events/serverEventProps';
import type StripeTypes from 'stripe';

import {
  extractProductId,
  getCustomerId,
  getStripe,
  deactivateSubscriptionRow,
  latestSubscriptionState,
  normalizeEmail,
  resolveAccountForSubscription,
  updateStoreSubscription,
} from '../lib/integrations/stripe';
import { DeveloperSubscriptionsRepository } from '../data_layer/DeveloperSubscriptionsRepository';
import { getDatabase } from '../data_layer';
import { StripeController } from '../controllers/StripeController/StripeController';
import UsersRepository from '../data_layer/UsersRepository';
import UserPassRepository, {
  type PassKind,
} from '../data_layer/UserPassRepository';
import AnonymousPassRepository from '../data_layer/AnonymousPassRepository';
import DayPassCreditRepository from '../data_layer/DayPassCreditRepository';
import PassClaimTokensRepository from '../data_layer/PassClaimTokensRepository';
import RefundedPaymentIntentsRepository from '../data_layer/RefundedPaymentIntentsRepository';
import { SendAnonymousPassClaimEmailUseCase } from '../usecases/passes/SendAnonymousPassClaimEmailUseCase';
import { GrantUnclaimedPassUseCase } from '../usecases/passes/GrantUnclaimedPassUseCase';
import {
  EndRefundedPassUseCase,
  isFullRefund,
} from '../usecases/passes/EndRefundedPassUseCase';
import {
  createRemoveRefundedPackCreditsUseCase,
  type ReversedCharge,
} from '../usecases/ai/RemoveRefundedPackCreditsUseCase';
import {
  PASS_CLAIM_WINDOW_MS,
  PASS_DURATION_MS,
  isAnonymousPassKind,
} from '../usecases/passes/passDurations';
import TokenRepository from '../data_layer/TokenRepository';
import AuthenticationService from '../services/AuthenticationService';
import { getDefaultEmailService } from '../services/EmailService/EmailService';
import { PersistStripeSessionUseCase } from '../usecases/checkout/PersistStripeSessionUseCase';
import { consentedSessionAnonId } from '../usecases/checkout/checkoutMetadata';
import hashToken from '../lib/misc/hashToken';
import { purchaseTransactionId } from '../lib/analytics/purchaseTransactionId';
import { errorName } from '../lib/log/errorName';
import { emailHash } from '../lib/emailHash';
import { track } from '../services/events/track';
import { getEventsSink } from '../services/events/eventsSinkInstance';
import AbandonedCheckoutRecoveryRepository from '../data_layer/AbandonedCheckoutRecoveryRepository';
import { SendAbandonedCheckoutRecoveryOnExpiryUseCase } from '../usecases/ops/SendAbandonedCheckoutRecoveryOnExpiryUseCase';
import { UserVisibleErrorsRepository } from '../data_layer/UserVisibleErrorsRepository';
import { RecordUserVisibleErrorUseCase } from '../usecases/observability/RecordUserVisibleErrorUseCase';
import { recordStripeWebhook } from '../services/stripeWebhookTimestamp';
import { isPassFirstTestArm } from '../lib/upload/passFirstArm';
import {
  connectorOriginEventProps,
  readConnectorOriginMetadata,
} from '../lib/mcp/connectorLink';
import { AiCreditGrantsRepository } from '../data_layer/AiCreditGrantsRepository';
import {
  CREDIT_PACK_CREDITS,
  CREDIT_PACK_EXPIRY_DAYS,
  CREDIT_PACK_PRICE_CENTS,
} from '../usecases/checkout/creditPack';

const DAY_MS = 24 * 60 * 60 * 1000;

const WebhooksRouter = () => {
  const router = express.Router();
  const database = getDatabase();
  const stripe = getStripe();
  const usersRepository = new UsersRepository(database);
  const tokenRepository = new TokenRepository(database);
  const authService = new AuthenticationService(
    tokenRepository,
    usersRepository
  );
  const persistStripeSessionUseCase = new PersistStripeSessionUseCase(
    stripe,
    database
  );
  const controller = new StripeController(
    authService,
    persistStripeSessionUseCase,
    new UserPassRepository(database)
  );
  const abandonedCheckoutRecoveryUseCase =
    new SendAbandonedCheckoutRecoveryOnExpiryUseCase(
      new AbandonedCheckoutRecoveryRepository(database),
      getDefaultEmailService(),
      getEventsSink()
    );
  const recordErrorUseCase = new RecordUserVisibleErrorUseCase(
    new UserVisibleErrorsRepository(database)
  );
  const sendAnonymousPassClaimEmailUseCase =
    new SendAnonymousPassClaimEmailUseCase(
      new PassClaimTokensRepository(database),
      getDefaultEmailService(),
      getEventsSink()
    );
  const grantUnclaimedPassUseCase = new GrantUnclaimedPassUseCase(
    new AnonymousPassRepository(database),
    new UserPassRepository(database),
    usersRepository,
    getEventsSink()
  );
  const endRefundedPassUseCase = new EndRefundedPassUseCase(
    new UserPassRepository(database),
    new AnonymousPassRepository(database),
    new RefundedPaymentIntentsRepository(database),
    getEventsSink()
  );
  const removeRefundedPackCreditsUseCase =
    createRemoveRefundedPackCreditsUseCase(database, stripe, getEventsSink());

  const removeReversedPackCredits = async (
    charge: ReversedCharge
  ): Promise<void> => {
    const outcome = await removeRefundedPackCreditsUseCase.execute(charge);
    console.info('credits.reversal', {
      ...outcome,
      reason: charge.reason,
      payment_intent_id_hash:
        charge.paymentIntentId == null
          ? null
          : hashToken(charge.paymentIntentId),
    });
  };

  /**
   * @swagger
   * /webhook:
   *   post:
   *     summary: Stripe webhook handler
   *     description: Handle Stripe webhook events for payment processing and subscription management
   *     tags: [Webhooks]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             description: Stripe webhook event payload
   *     responses:
   *       200:
   *         description: Webhook processed successfully
   *       400:
   *         description: Invalid webhook signature or payload
   *         content:
   *           text/plain:
   *             schema:
   *               type: string
   *               example: "Webhook Error: Invalid signature"
   *     security: []
   *     x-webhook-events:
   *       - customer.subscription.updated
   *       - customer.subscription.deleted
   *       - checkout.session.completed
   *       - checkout.session.expired
   *       - charge.refunded
   *       - charge.dispute.closed
   */
  router.post(
    '/webhook',
    // @ts-ignore
    express.raw({ type: 'application/json' }),
    async (
      request: express.Request,
      response: express.Response
    ): Promise<void> => {
      const sig = request.headers['stripe-signature'];
      const stripe = getStripe();
      let event;

      try {
        event = stripe.webhooks.constructEvent(
          request.body,
          // @ts-ignore
          sig,
          process.env.STRIPE_ENDPOINT_SECRET
        );
      } catch (err) {
        const rawMessage = err instanceof Error ? err.message : String(err);
        const truncatedMessage = rawMessage.slice(0, 200);
        await recordErrorUseCase.execute({
          userId: null,
          surface: 'stripe_webhook',
          code: 'stripe_webhook_signature_invalid',
          context: { message: truncatedMessage },
        });
        // @ts-ignore
        response.status(400).send(`Webhook Error: ${err.message}`);
        console.error(err);
        return;
      }

      recordStripeWebhook();

      const alertUnlinkedPayment = async (
        customer: StripeTypes.Customer,
        subscription: StripeTypes.Subscription,
        customerId: string | null
      ): Promise<void> => {
        await recordErrorUseCase.execute({
          userId: null,
          surface: 'stripe_provisioning',
          code: 'unlinked_payment',
          context: {
            email_hash:
              customer.email != null ? hashToken(customer.email) : null,
            customer_id_hash: customerId != null ? hashToken(customerId) : null,
            product_id: extractProductId(subscription),
          },
        });
        console.error(
          '[webhook] unlinked payment: no account resolved for active subscription',
          {
            customer_id_hash: customerId != null ? hashToken(customerId) : null,
          }
        );
      };

      const provisionSubscription = async (
        subscription: StripeTypes.Subscription
      ): Promise<boolean> => {
        const customerId = getCustomerId(subscription.customer as string);
        if (customerId == null) {
          console.error('No customer ID found');
          return false;
        }
        const customer = (await stripe.customers.retrieve(
          customerId
        )) as StripeTypes.Customer;
        const current = await latestSubscriptionState(subscription);
        const provisionResult = await updateStoreSubscription(
          getDatabase(),
          customer,
          current
        );
        if (provisionResult.status === 'unlinked') {
          await alertUnlinkedPayment(customer, current, customerId);
        }
        return true;
      };

      // Handle the event
      switch (event.type) {
        case 'customer.subscription.created': {
          const subscriptionCreated = event.data
            .object as StripeTypes.Subscription;
          await provisionSubscription(subscriptionCreated);
          break;
        }
        case 'customer.subscription.updated':
          const customerSubscriptionUpdated = event.data.object;
          const customerId = getCustomerId(
            customerSubscriptionUpdated.customer as string
          );
          if (!customerId) {
            console.error('No customer ID found');
            return;
          }
          const customer = (await stripe.customers.retrieve(
            customerId
          )) as StripeTypes.Customer;

          {
            const currentSubscription = await latestSubscriptionState(
              customerSubscriptionUpdated
            );
            const updatedProvisionResult = await updateStoreSubscription(
              getDatabase(),
              customer,
              currentSubscription
            );
            if (
              updatedProvisionResult.status === 'unlinked' &&
              currentSubscription.status === 'active'
            ) {
              await alertUnlinkedPayment(
                customer,
                currentSubscription,
                customerId
              );
            }

            const previousPause = (
              event.data.previous_attributes as {
                pause_collection?: unknown;
              } | null
            )?.pause_collection;
            const autoResumed =
              previousPause != null &&
              customerSubscriptionUpdated.pause_collection == null &&
              customerSubscriptionUpdated.status === 'active';
            if (autoResumed) {
              track('subscription_pause_resumed', {
                userId: updatedProvisionResult.resolvedUserId,
                props: { trigger: 'stripe_auto_resume' },
              });
            }
          }

          {
            const updatedProductId =
              customerSubscriptionUpdated.items?.data?.[0]?.price?.product;
            const autoSyncProductId = process.env.AUTO_SYNC_PRODUCT_ID;
            if (
              autoSyncProductId != null &&
              updatedProductId === autoSyncProductId
            ) {
              if (customerSubscriptionUpdated.status === 'active') {
                console.info('auto_sync.subscription.activated', {
                  subscription_status: customerSubscriptionUpdated.status,
                });
              } else if (
                customerSubscriptionUpdated.cancel_at_period_end === true
              ) {
                console.info('auto_sync.subscription.canceled', {
                  subscription_status: customerSubscriptionUpdated.status,
                  access_until: new Date(
                    (customerSubscriptionUpdated.cancel_at ?? 0) * 1000
                  ).toISOString(),
                });
              }
            }
          }

          if (
            customerSubscriptionUpdated.cancel_at_period_end === true &&
            event.data.previous_attributes?.cancel_at_period_end === false &&
            'email' in customer
          ) {
            console.info('Subscription cancellation scheduled', {
              email_hash:
                customer.email != null ? hashToken(customer.email) : null,
              access_until: new Date(
                (customerSubscriptionUpdated.cancel_at ?? 0) * 1000
              ).toISOString(),
            });
          }
          break;
        case 'customer.subscription.deleted':
          const customerSubscriptionDeleted = event.data.object;
          if (typeof customerSubscriptionDeleted.customer === 'string') {
            const deletedCustomerId = getCustomerId(
              customerSubscriptionDeleted.customer
            );
            if (!deletedCustomerId) {
              console.error('No customer ID found');
              return;
            }
            const customerDeleted =
              await stripe.customers.retrieve(deletedCustomerId);

            // Guarding on the payer email alone treats every subscription paid
            // under a different address than the account — the supported
            // linked_email shape — as belonging to nobody, so the row stays
            // active and a cancelled customer keeps paid access. Resolve the
            // account the same way updateStoreSubscription does, so only a
            // customer that matches no account at all is skipped.
            // Before the account guard, because deactivation never needed an
            // account. A developer-tier row can exist with no user_id, and
            // nothing sweeps subscriptions_developer — no reconcile, no startup
            // sync — so a row skipped here stays active forever.
            await new DeveloperSubscriptionsRepository(
              getDatabase()
            ).deactivateBySubscriptionId(customerSubscriptionDeleted.id);

            const deletedAccount = await resolveAccountForSubscription(
              getDatabase(),
              customerSubscriptionDeleted,
              deletedCustomerId,
              normalizeEmail(
                'email' in customerDeleted ? customerDeleted.email : null
              )
            );
            if (!deletedAccount) {
              await deactivateSubscriptionRow(
                getDatabase(),
                customerSubscriptionDeleted
              );
              break;
            }

            await updateStoreSubscription(
              getDatabase(),
              customerDeleted as StripeTypes.Customer,
              customerSubscriptionDeleted
            );

            const deletedProductId =
              customerSubscriptionDeleted.items?.data?.[0]?.price?.product;
            const autoSyncProductIdForDelete = process.env.AUTO_SYNC_PRODUCT_ID;
            if (
              autoSyncProductIdForDelete != null &&
              deletedProductId === autoSyncProductIdForDelete
            ) {
              console.info('auto_sync.subscription.canceled', {
                subscription_status: 'deleted',
              });
            }
          }
          break;
        case 'checkout.session.completed': {
          const session: StripeTypes.Checkout.Session = event.data.object;
          const sessionMeta = (session.metadata ?? {}) as Record<
            string,
            string
          >;
          const passKind = sessionMeta.pass_kind as PassKind | undefined;

          const pricingVariant = sessionMeta.pricing_variant;
          const surface = sessionMeta.surface;
          const billingInterval = sessionMeta.interval;
          const attribution = adClickEventProps(
            pickAdClickMetadata(sessionMeta)
          );
          // The Google Ads offline-conversion CSV reads these back off the
          // stored checkout_completed event, so an ad-attributed paid purchase
          // reaches Google server-side even when the browser tag was blocked.
          // order_source marks the row as webhook-written; the feed counts only
          // marked rows, and a client cannot set this key via /api/events/track.
          const purchaseProps =
            session.payment_status === 'paid'
              ? {
                  [ORDER_SOURCE_PROP]: ORDER_SOURCE_STRIPE_WEBHOOK,
                  order_id: session.id,
                  ...(session.amount_total != null
                    ? { value_cents: session.amount_total }
                    : {}),
                  ...(session.currency != null && session.currency !== ''
                    ? { currency: session.currency }
                    : {}),
                }
              : {};
          const userIdMeta = Number.parseInt(sessionMeta.user_id ?? '', 10);
          track('checkout_completed', {
            userId: Number.isNaN(userIdMeta) ? null : userIdMeta,
            anonymousId: consentedSessionAnonId(sessionMeta),
            props: {
              plan:
                passKind ??
                (session.mode === 'subscription' ? 'subscription' : 'payment'),
              ...(pricingVariant != null && pricingVariant !== ''
                ? { variant: pricingVariant }
                : {}),
              ...(surface != null && surface !== '' ? { surface } : {}),
              ...(isPassFirstTestArm(sessionMeta.pass_first_arm)
                ? { pass_first_arm: sessionMeta.pass_first_arm }
                : {}),
              ...connectorOriginEventProps(
                readConnectorOriginMetadata(sessionMeta)
              ),
              ...(billingInterval != null && billingInterval !== ''
                ? { interval: billingInterval }
                : {}),
              ...(typeof session.recovered_from === 'string' &&
              session.recovered_from !== ''
                ? { recovered: true }
                : {}),
              ...attribution,
              ...purchaseProps,
            },
          });

          // One GA4 purchase per paid session, sent after the grant attempt
          // so a slow GA4 call never delays the grant itself. The send is
          // bounded (GA4Service timeout) so it cannot push this response past
          // Stripe's delivery timeout and provoke a redelivery. Checkout only
          // stamps ga_client_id when the buyer consented to analytics and had
          // a GA cookie; without it there is nothing to attribute and no
          // identifier may go to Google.
          const reportPurchaseToGa4 = async () => {
            const gaClientId = sessionMeta.ga_client_id;
            if (session.payment_status !== 'paid' || gaClientId == null) {
              return;
            }
            try {
              const { sendPurchaseEvent } =
                await import('../services/GA4Service');
              await sendPurchaseEvent({
                transactionId: session.id,
                valueCents: session.amount_total ?? 0,
                currency: session.currency ?? 'usd',
                clientId: gaClientId,
                sessionId: sessionMeta.ga_session_id,
              });
            } catch (ga4Error) {
              console.error(
                `[ga4] failed to send purchase event: ${errorName(ga4Error)}`
              );
            }
          };

          if (passKind != null && isAnonymousPassKind(passKind)) {
            const paymentIntentId =
              typeof session.payment_intent === 'string'
                ? session.payment_intent
                : null;
            const durationMs = PASS_DURATION_MS[passKind];
            const now = new Date();

            if (sessionMeta.pass_anonymous === '1') {
              if (paymentIntentId == null) {
                console.warn('pass.webhook.missing_metadata', {
                  pass_kind: passKind,
                  reason: 'no_payment_intent',
                  anonymous: true,
                });
                response.send();
                return;
              }
              try {
                const anonRepo = new AnonymousPassRepository(getDatabase());
                const expiresAt = new Date(
                  now.getTime() + PASS_CLAIM_WINDOW_MS
                );
                const buyerEmail =
                  session.customer_details?.email ??
                  session.customer_email ??
                  null;
                const alreadyGranted = await anonRepo.findBySessionId(
                  session.id
                );
                // A refund Stripe delivered before this event: the insert
                // below lands the pass already ended (checked inside the
                // INSERT), and no claim email or account link goes out. Read
                // before the insert so a failure here leaves nothing written
                // and the 500 retry starts clean.
                const endedByRefund =
                  await new RefundedPaymentIntentsRepository(
                    getDatabase()
                  ).isRefunded(paymentIntentId);
                const granted = await anonRepo.insert({
                  stripeSessionId: session.id,
                  kind: passKind,
                  expiresAt,
                  paymentIntentId,
                  buyerEmailHash:
                    buyerEmail == null ? null : emailHash(buyerEmail),
                });
                console.info('pass.granted.anonymous', {
                  kind: passKind,
                  expires_at: granted.expires_at.toISOString(),
                  payment_intent_id_hash: hashToken(paymentIntentId),
                });

                if (endedByRefund) {
                  console.info('pass.granted.already_refunded', {
                    kind: passKind,
                    anonymous: true,
                    payment_intent_id_hash: hashToken(paymentIntentId),
                  });
                }

                let autoLinked = false;
                if (alreadyGranted == null && !endedByRefund) {
                  const accountEmail = session.custom_fields
                    ?.find((field) => field.key === 'account_email')
                    ?.text?.value?.trim();
                  if (accountEmail != null && accountEmail !== '') {
                    // The insert above has committed, and a retried delivery
                    // skips this block, so a failure here must not fail the
                    // webhook: fall through to the claim email instead.
                    try {
                      const outcome = await grantUnclaimedPassUseCase.execute(
                        { anonymousPassId: granted.id, email: accountEmail },
                        now
                      );
                      if (outcome.success) {
                        autoLinked = true;
                        track('pass_account_email_autolinked', {
                          userId: outcome.userId,
                          props: { kind: passKind },
                        });
                        console.info('pass.autolinked', {
                          user_id: outcome.userId,
                          kind: passKind,
                          payment_intent_id_hash: hashToken(paymentIntentId),
                        });
                      }
                    } catch (autolinkError) {
                      console.error('pass.autolink.failed', autolinkError);
                    }
                  }
                }

                if (
                  !autoLinked &&
                  !endedByRefund &&
                  alreadyGranted == null &&
                  buyerEmail != null
                ) {
                  try {
                    await sendAnonymousPassClaimEmailUseCase.execute({
                      anonymousPassId: granted.id,
                      kind: passKind,
                      buyerEmail,
                    });
                  } catch (claimEmailError) {
                    console.error(
                      'pass.claim_email.send_failed',
                      claimEmailError
                    );
                  }
                }
              } catch (passError) {
                // Nothing after the insert can throw out of this block, so a
                // failure here means no pass was written. Return non-2xx so
                // Stripe retries rather than leaving a paid buyer without one.
                console.error('pass.webhook.grant_failed', passError);
                response.status(500).send();
                return;
              }
              await reportPurchaseToGa4();
              response.send();
              return;
            }

            const rawUserId = sessionMeta.user_id;
            const passUserId =
              rawUserId == null ? Number.NaN : Number.parseInt(rawUserId, 10);
            if (Number.isNaN(passUserId) || passUserId <= 0) {
              console.warn('pass.webhook.missing_metadata', {
                raw_user_id: rawUserId,
                pass_kind: passKind,
              });
              response.send();
              return;
            }
            if (paymentIntentId == null) {
              console.warn('pass.webhook.missing_metadata', {
                user_id: passUserId,
                pass_kind: passKind,
                reason: 'no_payment_intent',
              });
              response.send();
              return;
            }
            try {
              const passRepo = new UserPassRepository(getDatabase());
              const granted = await passRepo.upsertWithExtension(
                passUserId,
                passKind,
                durationMs,
                paymentIntentId,
                now
              );
              console.info(
                granted.expires_at <= new Date()
                  ? 'pass.granted.already_refunded'
                  : 'pass.granted',
                {
                  user_id: passUserId,
                  kind: passKind,
                  expires_at: granted.expires_at.toISOString(),
                  payment_intent_id_hash: hashToken(paymentIntentId),
                }
              );
              if (sessionMeta.day_pass_credit === '1') {
                const marked = await new DayPassCreditRepository(
                  getDatabase()
                ).markRedeemedBySession(session.id, now);
                console.info('pass.day_pass_credit.redeemed', {
                  user_id: passUserId,
                  newly_marked: marked,
                });
              }
            } catch (passError) {
              // The upsert is keyed by payment intent, so a retry is safe.
              console.error('pass.webhook.grant_failed', passError);
              response.status(500).send();
              return;
            }
            await reportPurchaseToGa4();
            response.send();
            return;
          }

          if (sessionMeta.credit_pack === '1') {
            const rawCreditUserId = sessionMeta.user_id;
            const creditUserId =
              rawCreditUserId == null
                ? Number.NaN
                : Number.parseInt(rawCreditUserId, 10);
            if (Number.isNaN(creditUserId) || creditUserId <= 0) {
              console.warn('credits.webhook.missing_metadata', {
                raw_user_id: rawCreditUserId,
              });
              response.send();
              return;
            }
            const amountTotal = session.amount_total ?? 0;
            if (amountTotal < CREDIT_PACK_PRICE_CENTS) {
              console.warn('credits.webhook.amount_mismatch', {
                user_id: creditUserId,
                amount_total: amountTotal,
              });
              response.send();
              return;
            }
            const now = new Date();
            const expiresAt = new Date(
              now.getTime() + CREDIT_PACK_EXPIRY_DAYS * DAY_MS
            );
            try {
              const grantsRepo = new AiCreditGrantsRepository(getDatabase());
              const granted = await grantsRepo.insertPackGrant({
                userId: creditUserId,
                amountCredits: CREDIT_PACK_CREDITS,
                expiresAt,
                stripeSessionId: session.id,
                paymentIntentId:
                  typeof session.payment_intent === 'string'
                    ? session.payment_intent
                    : (session.payment_intent?.id ?? null),
              });
              console.info('credits.granted', {
                user_id: creditUserId,
                amount_credits: CREDIT_PACK_CREDITS,
                expires_at: expiresAt.toISOString(),
                inserted: granted,
              });
              if (granted) {
                track('credits_purchase_completed', {
                  userId: creditUserId,
                  props: { credits: CREDIT_PACK_CREDITS },
                });
              }
            } catch (creditsError) {
              // The insert is keyed by session id, so a retry is safe.
              console.error('credits.webhook.grant_failed', creditsError);
              response.status(500).send();
              return;
            }
            await reportPurchaseToGa4();
            response.send();
            return;
          }

          const amount = session.amount_total ?? 0;

          const LIFE_TIME_PRICE = 9600;
          const lifetimePriceIdsEnv = process.env.LIFETIME_PRICE_IDS ?? '';
          const lifetimePriceIds = lifetimePriceIdsEnv
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.length > 0);

          if (amount >= LIFE_TIME_PRICE) {
            try {
              const expandedSession = await stripe.checkout.sessions.retrieve(
                session.id,
                { expand: ['line_items'] }
              );
              const sessionPrice =
                expandedSession.line_items?.data?.[0]?.price ?? null;
              // price.product is a prod_ string because the price is not
              // expanded, but the allowlist is configured with the price ID.
              // Comparing against only one shape means a correct configuration
              // in the other shape never matches and the buyer stays on a free
              // account, so match either.
              const sessionPriceIds = [
                sessionPrice?.id,
                sessionPrice?.product,
              ].filter((value): value is string => typeof value === 'string');
              const isAllowlistedProduct = sessionPriceIds.some((value) =>
                lifetimePriceIds.includes(value)
              );

              if (isAllowlistedProduct) {
                // A guest checkout has no customer record. Asking Stripe for
                // one would fail on every redelivery, so use the payer email
                // the session carries.
                const customerId = getCustomerId(session.customer);
                const lifeTimeCustomer =
                  customerId == null
                    ? null
                    : await stripe.customers.retrieve(customerId);
                const lifeTimeEmail =
                  lifeTimeCustomer == null
                    ? (session.customer_details?.email ?? null)
                    : 'email' in lifeTimeCustomer
                      ? lifeTimeCustomer.email
                      : null;
                const customerIdHash =
                  customerId == null ? null : hashToken(customerId);

                if (lifeTimeEmail == null) {
                  console.error(
                    '[webhook] checkout.session.completed: lifetime customer has no email; quota not unlocked',
                    { customer_id_hash: customerIdHash }
                  );
                } else {
                  const users = new UsersRepository(getDatabase());
                  const rowsAffected = await users.updatePatreonByEmail(
                    lifeTimeEmail,
                    true
                  );
                  if (rowsAffected === 0) {
                    await recordErrorUseCase.execute({
                      userId: null,
                      surface: 'stripe_provisioning',
                      code: 'unlinked_lifetime_payment',
                      context: {
                        email_hash: hashToken(lifeTimeEmail),
                        customer_id_hash: customerIdHash,
                      },
                    });
                    console.error(
                      `[webhook] checkout.session.completed: no user row matched a lifetime purchase email (hash=${hashToken(
                        lifeTimeEmail
                      )}); quota NOT unlocked.`
                    );
                  } else {
                    console.info(
                      '[webhook] checkout.session.completed: unlocked lifetime access',
                      {
                        email_hash: hashToken(lifeTimeEmail),
                        rows_updated: rowsAffected,
                      }
                    );
                  }
                }
              } else {
                // A payment this large that grants nothing is the failure the
                // lifetime alarm exists for, so it reports from here rather
                // than from inside the branch that only runs on a match.
                await recordErrorUseCase.execute({
                  userId: null,
                  surface: 'stripe_provisioning',
                  code: 'unmatched_high_value_payment',
                  context: {
                    amount_total: amount,
                    session_price_ids: sessionPriceIds,
                    allowlist_configured: lifetimePriceIds.length > 0,
                  },
                });
                console.error(
                  `[webhook] checkout.session.completed: session ${purchaseTransactionId(session.id)} amount=${amount} matched no entry in LIFETIME_PRICE_IDS (candidates=${sessionPriceIds.join('|')}); no lifetime grant`
                );
              }
            } catch (error) {
              console.error(
                '[webhook] checkout.session.completed: failed to unlock lifetime access',
                error
              );
              response.status(500).send();
              return;
            }
          }

          await reportPurchaseToGa4();
          console.log('checkout.session.completed');
          break;
        }
        case 'checkout.session.expired': {
          const expiredSession = event.data.object as {
            id: string;
            customer_details?: { email?: string | null } | null;
            customer_email?: string | null;
            metadata?: Record<string, string> | null;
            after_expiration?: {
              recovery?: {
                url?: string | null;
                expires_at?: number | null;
              } | null;
            } | null;
          };
          // A credit checkout expires by design when its offer ends; the
          // generic recovery email would point the buyer at list price.
          if (expiredSession.metadata?.day_pass_credit === '1') {
            console.info('checkout.session.expired.day_pass_credit_skipped');
            break;
          }
          const sessionEmail =
            expiredSession.customer_details?.email ??
            expiredSession.customer_email ??
            null;
          const recoveryUrl =
            expiredSession.after_expiration?.recovery?.url ?? null;
          const recoveryExpiresAtSeconds =
            expiredSession.after_expiration?.recovery?.expires_at;
          const recoveryExpiresAt =
            recoveryExpiresAtSeconds == null
              ? null
              : new Date(recoveryExpiresAtSeconds * 1000);
          await abandonedCheckoutRecoveryUseCase.execute(
            expiredSession.id,
            sessionEmail,
            recoveryUrl == null
              ? null
              : { url: recoveryUrl, expiresAt: recoveryExpiresAt }
          );
          break;
        }
        case 'charge.refunded': {
          const charge = event.data.object as StripeTypes.Charge;
          const paymentIntentId =
            typeof charge.payment_intent === 'string'
              ? charge.payment_intent
              : (charge.payment_intent?.id ?? null);
          const refundedCharge = {
            paymentIntentId,
            refunded: charge.refunded === true,
            amount: charge.amount ?? 0,
            amountRefunded: charge.amount_refunded ?? 0,
          };
          try {
            const outcome =
              await endRefundedPassUseCase.execute(refundedCharge);
            console.info('pass.refund', {
              ...outcome,
              payment_intent_id_hash:
                paymentIntentId == null ? null : hashToken(paymentIntentId),
            });
            if (outcome.status === 'no_pass') {
              await removeReversedPackCredits({
                paymentIntentId,
                reason: 'refund',
                full: isFullRefund(refundedCharge),
                amountCents: refundedCharge.amount,
                reversedCents: refundedCharge.amountRefunded,
                payer: {
                  customerId:
                    typeof charge.customer === 'string'
                      ? charge.customer
                      : (charge.customer?.id ?? null),
                  email: normalizeEmail(
                    charge.billing_details?.email ?? charge.receipt_email
                  ),
                  metadata: charge.metadata ?? null,
                },
              });
            }
          } catch (refundError) {
            // Ending the pass and taking back pack credits are both
            // idempotent, so a 500 here is safe: Stripe retries the delivery
            // and the retry finishes the job.
            console.error('pass.refund.failed', errorName(refundError));
            response.status(500).send();
            return;
          }
          break;
        }
        case 'charge.dispute.closed': {
          const dispute = event.data.object as StripeTypes.Dispute;
          if (dispute.status !== 'lost') {
            break;
          }
          const disputedPaymentIntentId =
            typeof dispute.payment_intent === 'string'
              ? dispute.payment_intent
              : (dispute.payment_intent?.id ?? null);
          try {
            await removeReversedPackCredits({
              paymentIntentId: disputedPaymentIntentId,
              reason: 'dispute',
              full: true,
              amountCents: dispute.amount,
              reversedCents: dispute.amount,
              payer: null,
            });
          } catch (disputeError) {
            console.error('credits.dispute.failed', errorName(disputeError));
            response.status(500).send();
            return;
          }
          break;
        }
        default:
          console.log(`Unhandled event type ${event.type}`);
      }

      // Return a 200 response to acknowledge receipt of the event
      response.send();
    }
  );

  /**
   * @swagger
   * /api/stripe/subscription-status:
   *   get:
   *     summary: Check user subscription status
   *     description: Check if the authenticated user has an active subscription
   *     tags: [Payments]
   *     responses:
   *       200:
   *         description: Subscription status information
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 authenticated:
   *                   type: boolean
   *                 hasActiveSubscription:
   *                   type: boolean
   *                 user:
   *                   type: object
   *                   properties:
   *                     email:
   *                       type: string
   *                     name:
   *                       type: string
   *                     patreon:
   *                       type: boolean
   *       401:
   *         description: Not authenticated
   *       500:
   *         description: Server error
   */
  router.get('/api/stripe/subscription-status', (req, res) =>
    controller.checkSubscriptionStatus(req, res)
  );

  return router;
};

export default WebhooksRouter;
