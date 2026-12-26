import express from 'express';
import RequireAuthentication from './middleware/RequireAuthentication';
import { ownerRateLimit } from './middleware/ownerRateLimit';
import { getDatabase } from '../data_layer';
import { getDefaultEmailService } from '../services/EmailService/EmailService';
import { getStripe } from '../lib/integrations/stripe';
import { SubscriptionService } from '../services/SubscriptionService';
import { ClaimSubscriptionUseCase } from '../usecases/subscriptions/ClaimSubscriptionUseCase';
import { ConfirmSubscriptionClaimUseCase } from '../usecases/subscriptions/ConfirmSubscriptionClaimUseCase';
import { ClaimPassUseCase } from '../usecases/passes/ClaimPassUseCase';
import { ConfirmPassClaimUseCase } from '../usecases/passes/ConfirmPassClaimUseCase';
import { SubscriptionClaimController } from '../controllers/SubscriptionClaimController';
import SubscriptionClaimTokensRepository from '../data_layer/SubscriptionClaimTokensRepository';
import SubscriptionClaimAuditRepository from '../data_layer/SubscriptionClaimAuditRepository';
import PassClaimTokensRepository from '../data_layer/PassClaimTokensRepository';
import AnonymousPassRepository from '../data_layer/AnonymousPassRepository';
import { UserPassRepository } from '../data_layer/UserPassRepository';
import UsersRepository from '../data_layer/UsersRepository';

const CLAIMS_PER_MINUTE = 10;

const SubscriptionClaimRouter = () => {
  const router = express.Router();
  const claimRateLimit = ownerRateLimit(CLAIMS_PER_MINUTE);
  const database = getDatabase();
  const tokensRepo = new SubscriptionClaimTokensRepository(database);
  const auditRepo = new SubscriptionClaimAuditRepository(database);
  const usersRepo = new UsersRepository(database);
  const anonPassRepo = new AnonymousPassRepository(database);
  const passTokensRepo = new PassClaimTokensRepository(database);
  const userPassRepo = new UserPassRepository(database);
  const emailService = getDefaultEmailService();
  const stripe = getStripe();

  const claimUseCase = new ClaimSubscriptionUseCase(
    tokensRepo,
    auditRepo,
    emailService,
    SubscriptionService,
    stripe
  );

  const confirmUseCase = new ConfirmSubscriptionClaimUseCase(
    database,
    tokensRepo,
    auditRepo,
    usersRepo,
    SubscriptionService,
    stripe
  );

  const claimPassUseCase = new ClaimPassUseCase(
    anonPassRepo,
    passTokensRepo,
    auditRepo,
    emailService,
    stripe
  );

  const confirmPassUseCase = new ConfirmPassClaimUseCase(
    database,
    passTokensRepo,
    anonPassRepo,
    userPassRepo,
    auditRepo
  );

  const controller = new SubscriptionClaimController(
    claimUseCase,
    confirmUseCase,
    claimPassUseCase,
    confirmPassUseCase
  );

  /**
   * @swagger
   * /api/subscriptions/claim:
   *   post:
   *     summary: Email a link to claim a subscription bought with another address
   *     tags: [Payments]
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               email:
   *                 type: string
   *     responses:
   *       200:
   *         description: The claim email was sent, or no subscription matched
   *       400:
   *         description: The email address is invalid
   *       401:
   *         description: Not signed in
   */
  router.post(
    '/api/subscriptions/claim',
    RequireAuthentication,
    claimRateLimit,
    (req, res) => controller.initiate(req, res)
  );

  router.post(
    '/api/subscriptions/claim/confirm',
    RequireAuthentication,
    claimRateLimit,
    (req, res) => controller.confirm(req, res)
  );

  /**
   * @swagger
   * /api/passes/claim/confirm:
   *   post:
   *     summary: Confirm a pass claim with the token from the claim email
   *     tags: [Payments]
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               token:
   *                 type: string
   *     responses:
   *       200:
   *         description: The pass is now on the signed-in account
   *       400:
   *         description: The token is missing or invalid
   *       401:
   *         description: Not signed in
   *       409:
   *         description: The pass was already claimed
   *       410:
   *         description: The pass has expired
   */
  router.post(
    '/api/passes/claim/confirm',
    RequireAuthentication,
    claimRateLimit,
    (req, res) => controller.confirmPass(req, res)
  );

  return router;
};

export default SubscriptionClaimRouter;
