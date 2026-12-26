import express from 'express';

import OpsController from '../controllers/OpsController';
import { GetOpsMetricsUseCase } from '../usecases/ops/GetOpsMetricsUseCase';
import { GetBusinessMetricsUseCase } from '../usecases/ops/GetBusinessMetricsUseCase';
import { GetConversionMetricsUseCase } from '../usecases/ops/GetConversionMetricsUseCase';
import { GetPerformanceMetricsUseCase } from '../usecases/ops/GetPerformanceMetricsUseCase';
import { GetReturnRateMetricsUseCase } from '../usecases/ops/GetReturnRateMetricsUseCase';
import { GetMindmapStorageMetricsUseCase } from '../usecases/ops/GetMindmapStorageMetricsUseCase';
import { MindmapStorageMetricsService } from '../services/ops/MindmapStorageMetricsService';
import StorageHandler from '../lib/storage/StorageHandler';
import { PopulateShowcaseUseCase } from '../usecases/ops/PopulateShowcaseUseCase';
import { ObservabilityRepository } from '../data_layer/ObservabilityRepository';
import { UnsupportedNotionBlockRepository } from '../data_layer/UnsupportedNotionBlockRepository';
import { ConversionOutputStatsRepository } from '../data_layer/ConversionOutputStatsRepository';
import { ParsePathSignatureRepository } from '../data_layer/ParsePathSignatureRepository';
import { ObservabilityQueryService } from '../services/observability/ObservabilityQueryService';
import { BusinessMetricsService } from '../services/ops/BusinessMetricsService';
import { ConversionMetricsService } from '../services/ops/ConversionMetricsService';
import { PerformanceMetricsService } from '../services/ops/PerformanceMetricsService';
import { ReturnRateMetricsService } from '../services/ops/ReturnRateMetricsService';
import { BusinessMetricsCacheRepository } from '../data_layer/BusinessMetricsCacheRepository';
import { CancellationFeedbackRepository } from '../data_layer/CancellationFeedbackRepository';
import { EmojiFeedbackRepository } from '../data_layer/EmojiFeedbackRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { UserPreferencesRepository } from '../data_layer/UserPreferencesRepository';
import { SetBlockIdIdentityUseCase } from '../usecases/ops/SetBlockIdIdentityUseCase';
import { ChangeUserEmailUseCase } from '../usecases/ops/ChangeUserEmailUseCase';
import { DeleteAccountByEmailUseCase } from '../usecases/ops/DeleteAccountByEmailUseCase';
import OpsDeleteAccountController from '../controllers/OpsDeleteAccountController';
import OpsConfirmEmailNoticesController from '../controllers/OpsConfirmEmailNoticesController';
import { SendConfirmEmailNoticesUseCase } from '../usecases/ops/SendConfirmEmailNoticesUseCase';
import OpsConfirmEmailFollowUpsController from '../controllers/OpsConfirmEmailFollowUpsController';
import { createSendConfirmEmailFollowUpsUseCase } from '../usecases/ops/createSendConfirmEmailFollowUpsUseCase';
import OpsAiGiftReminderController from '../controllers/OpsAiGiftReminderController';
import { createSendAiGiftReminderUseCase } from '../usecases/ops/createSendAiGiftReminderUseCase';
import { UnprovenPlanAccountsRepository } from '../data_layer/UnprovenPlanAccountsRepository';
import { isLockedOutOfPlan } from '../lib/subscriptions/payerAddressProof';
import { JobLockRepository } from '../data_layer/JobLockRepository';
import { AccountDeletionPreviewRepository } from '../data_layer/AccountDeletionPreviewRepository';
import OauthIdentitiesRepository from '../data_layer/OauthIdentitiesRepository';
import type { UsersId } from '../data_layer/public/Users';
import TokenRepository from '../data_layer/TokenRepository';
import AuthenticationService from '../services/AuthenticationService';
import { AppleTokenRevocationService } from '../services/AppleTokenRevocationService';
import { SubscriptionService } from '../services/SubscriptionService';
import { UserDeletionService } from '../services/UserDeletionService';
import { SubscriptionsSourceRepository } from '../data_layer/SubscriptionsSourceRepository';
import SuppressionEventsRepository from '../data_layer/SuppressionEventsRepository';
import { ShowcaseRepository } from '../data_layer/ShowcaseRepository';
import DownloadRepository from '../data_layer/DownloadRepository';
import NotionRepository from '../data_layer/NotionRespository';
import BlocksCacheRepository from '../data_layer/BlocksCacheRepository';
import DownloadService from '../services/DownloadService';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import { NotionService } from '../services/NotionService/NotionService';
import { getDatabase } from '../data_layer';
import RequireOpsAccess from './middleware/RequireOpsAccess';
import InactivityEmailRepository from '../data_layer/InactivityEmailRepository';
import { SendInactivityWarningsUseCase } from '../usecases/ops/SendInactivityWarningsUseCase';
import { getEventsSink } from '../services/events/eventsSinkInstance';
import { DeleteInactiveUsersUseCase } from '../usecases/ops/DeleteInactiveUsersUseCase';
import { GrantUnclaimedPassUseCase } from '../usecases/passes/GrantUnclaimedPassUseCase';
import { getDefaultEmailService } from '../services/EmailService/EmailService';
import { UserVisibleErrorsRepository } from '../data_layer/UserVisibleErrorsRepository';
import { JobsMetricsRepository } from '../data_layer/JobsMetricsRepository';
import { ConversionRuleScoresRepository } from '../data_layer/ConversionRuleScoresRepository';
import { EventsMetricsRepository } from '../data_layer/EventsMetricsRepository';
import { SyncStripeSubscriptionsUseCase } from '../usecases/ops/SyncStripeSubscriptionsUseCase';
import { GetUploadFunnelUseCase } from '../usecases/ops/GetUploadFunnelUseCase';
import { UploadFunnelService } from '../services/ops/UploadFunnelService';
import { GetCancelFunnelUseCase } from '../usecases/ops/GetCancelFunnelUseCase';
import { CancelFunnelService } from '../services/ops/CancelFunnelService';
import { GetAiUsageMetricsUseCase } from '../usecases/ops/GetAiUsageMetricsUseCase';
import { AiUsageMetricsService } from '../services/ops/AiUsageMetricsService';
import { GetEmailDeliveryMetricsUseCase } from '../usecases/ops/GetEmailDeliveryMetricsUseCase';
import { EmailDeliveryMetricsService } from '../services/ops/EmailDeliveryMetricsService';
import { EmailDeliveryMetricsRepository } from '../data_layer/EmailDeliveryMetricsRepository';
import { AiUsageMetricsRepository } from '../data_layer/AiUsageMetricsRepository';
import { GetLandingPageYieldUseCase } from '../usecases/ops/GetLandingPageYieldUseCase';
import { LandingPageYieldService } from '../services/ops/LandingPageYieldService';
import { LandingPageYieldRepository } from '../data_layer/LandingPageYieldRepository';
import { GetCustomerSignalsUseCase } from '../usecases/ops/GetCustomerSignalsUseCase';
import { CustomerSignalsService } from '../services/ops/CustomerSignalsService';
import { BehavioralDropoffRepository } from '../data_layer/BehavioralDropoffRepository';
import { GetPassUnlockMonitorUseCase } from '../usecases/ops/GetPassUnlockMonitorUseCase';
import { PassUnlockMonitorService } from '../services/ops/PassUnlockMonitorService';
import { GetPaidValueMonitorUseCase } from '../usecases/ops/GetPaidValueMonitorUseCase';
import { PaidValueMonitorService } from '../services/ops/PaidValueMonitorService';
import PaidValueSubscriptionsRepository from '../data_layer/PaidValueSubscriptionsRepository';
import UserPassRepository from '../data_layer/UserPassRepository';
import AnonymousPassRepository from '../data_layer/AnonymousPassRepository';
import { updateStripeSubscriptions } from '../lib/storage/jobs/helpers/updateStripeSubscriptions';
import EventsRepository from '../data_layer/EventsRepository';
import { FeatureFlagsRepository } from '../data_layer/FeatureFlagsRepository';
import { ListFeatureFlagsUseCase } from '../usecases/ops/ListFeatureFlagsUseCase';
import { SetFeatureFlagUseCase } from '../usecases/ops/SetFeatureFlagUseCase';
import { getStripe } from '../lib/integrations/stripe';
import { OrphanedSubscriptionsRepository } from '../data_layer/OrphanedSubscriptionsRepository';
import { SubscriptionRecoveryNotificationsRepository } from '../data_layer/SubscriptionRecoveryNotificationsRepository';
import { GetOrphanedSubscriptionsUseCase } from '../usecases/ops/GetOrphanedSubscriptionsUseCase';
import { ReconcileOrphanedSubscriptionsUseCase } from '../usecases/ops/ReconcileOrphanedSubscriptionsUseCase';
import { ErrorEventRepository } from '../data_layer/ErrorEventRepository';
import { TodaySnapshotService } from '../services/ops/TodaySnapshotService';
import { GetTodaySnapshotUseCase } from '../usecases/ops/GetTodaySnapshotUseCase';
import { PruneDeadUploadsUseCase } from '../usecases/ops/PruneDeadUploadsUseCase';
import UploadRepository from '../data_layer/UploadRespository';
import { createGetHeardAboutAnswersUseCase } from '../usecases/ops/createGetHeardAboutAnswersUseCase';

const OpsRouter = () => {
  const router = express.Router();
  router.use('/api/ops', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  const database = getDatabase();
  const opsAuthService = new AuthenticationService(
    new TokenRepository(database),
    new UsersRepository(database)
  );
  const repo = new ObservabilityRepository(database);
  const queryService = new ObservabilityQueryService(
    repo,
    new UnsupportedNotionBlockRepository(database),
    new ConversionOutputStatsRepository(database),
    new ParsePathSignatureRepository(database)
  );

  const businessMetricsService = new BusinessMetricsService({
    cacheRepository: new BusinessMetricsCacheRepository(database),
    cancellationRepository: new CancellationFeedbackRepository(database),
    emojiFeedbackRepository: new EmojiFeedbackRepository(database),
    happyScoreAskRepository: new EventsRepository(database),
    signupCountryRepository: new UsersRepository(database),
    signupCountsRepository: new UsersRepository(database),
    subscriptionsRepository: new SubscriptionsSourceRepository(database),
    passSalesRepository: new EventsMetricsRepository(database),
  });

  const conversionMetricsService = new ConversionMetricsService(
    new JobsMetricsRepository(database),
    new EventsMetricsRepository(database),
    new ConversionRuleScoresRepository(database)
  );
  const performanceMetricsService = new PerformanceMetricsService(
    database,
    new UserVisibleErrorsRepository(database)
  );

  const passUnlockMonitorService = new PassUnlockMonitorService({
    userPasses: new UserPassRepository(database),
    anonymousPasses: new AnonymousPassRepository(database),
  });
  const paidValueMonitorService = new PaidValueMonitorService({
    userPasses: new UserPassRepository(database),
    anonymousPasses: new AnonymousPassRepository(database),
    subscriptions: new PaidValueSubscriptionsRepository(database),
    events: new EventsMetricsRepository(database),
  });
  const errorEventRepository = new ErrorEventRepository(database);
  const todaySnapshotService = new TodaySnapshotService(
    {
      business: () => businessMetricsService.getMetrics(),
      conversion: () => conversionMetricsService.getMetrics(),
      unresolvedErrorGroups: () =>
        errorEventRepository.countGroups(undefined, 'unresolved'),
      passUnlock: (since, now) =>
        passUnlockMonitorService.getStatus(since, now),
      paidValue: (since, now) => paidValueMonitorService.getStatus(since, now),
    },
    new BusinessMetricsCacheRepository(database)
  );

  const showcaseRepo = new ShowcaseRepository(database);
  const populateShowcase = new PopulateShowcaseUseCase(
    showcaseRepo,
    new NotionService(
      new NotionRepository(database),
      undefined,
      new BlocksCacheRepository(database)
    ),
    new ApkgPreviewService(),
    new DownloadService(new DownloadRepository(database))
  );

  const emailService = getDefaultEmailService();

  const storageHandler = new StorageHandler();
  const mindmapStorageService = new MindmapStorageMetricsService(() =>
    storageHandler.listMindmapObjects()
  );

  const controller = new OpsController(
    new GetOpsMetricsUseCase(queryService),
    new GetBusinessMetricsUseCase(businessMetricsService),
    new GetConversionMetricsUseCase(conversionMetricsService),
    populateShowcase,
    showcaseRepo,
    new SendInactivityWarningsUseCase(
      new InactivityEmailRepository(database),
      emailService
    ),
    new GetPerformanceMetricsUseCase(performanceMetricsService),
    new GetReturnRateMetricsUseCase(new ReturnRateMetricsService(database)),
    new GetMindmapStorageMetricsUseCase(mindmapStorageService),
    new DeleteInactiveUsersUseCase(
      new InactivityEmailRepository(database),
      new UserDeletionService(
        new UsersRepository(database),
        new StorageHandler(),
        new NotionRepository(database)
      ),
      new SuppressionEventsRepository(database),
      new AppleTokenRevocationService(
        new OauthIdentitiesRepository(database),
        opsAuthService,
        'inactive_deletion'
      )
    ),
    new SyncStripeSubscriptionsUseCase(() => updateStripeSubscriptions()),
    new ListFeatureFlagsUseCase(new FeatureFlagsRepository(database)),
    new SetFeatureFlagUseCase(new FeatureFlagsRepository(database)),
    new GetUploadFunnelUseCase(
      new UploadFunnelService({ eventsRepo: new EventsRepository(database) })
    ),
    new GetOrphanedSubscriptionsUseCase(
      new OrphanedSubscriptionsRepository(database)
    ),
    new ReconcileOrphanedSubscriptionsUseCase(
      new OrphanedSubscriptionsRepository(database),
      new SubscriptionRecoveryNotificationsRepository(database),
      emailService,
      async (customerId: string) => {
        const customer = await getStripe().customers.retrieve(customerId);
        return 'email' in customer ? (customer.email ?? null) : null;
      }
    ),
    new GetLandingPageYieldUseCase(
      new LandingPageYieldService({
        repo: new LandingPageYieldRepository(database),
      })
    ),
    new GetCustomerSignalsUseCase(
      new CustomerSignalsService({
        cancellation: new CancellationFeedbackRepository(database),
        emoji: new EmojiFeedbackRepository(database),
        failedConversion: new JobsMetricsRepository(database),
        emptyBack: new ConversionOutputStatsRepository(database),
        behavioralDropoff: new BehavioralDropoffRepository(database),
      })
    ),
    new GetPassUnlockMonitorUseCase(passUnlockMonitorService),
    new GetCancelFunnelUseCase(
      new CancelFunnelService({ eventsRepo: new EventsRepository(database) })
    ),
    new GetPaidValueMonitorUseCase(paidValueMonitorService),
    new GetAiUsageMetricsUseCase(
      new AiUsageMetricsService({
        repo: new AiUsageMetricsRepository(database),
      })
    ),
    new GrantUnclaimedPassUseCase(
      new AnonymousPassRepository(database),
      new UserPassRepository(database),
      new UsersRepository(database),
      getEventsSink()
    ),
    new SetBlockIdIdentityUseCase(
      new UsersRepository(database),
      new UserPreferencesRepository(database)
    ),
    new ChangeUserEmailUseCase(new UsersRepository(database), getEventsSink()),
    new GetEmailDeliveryMetricsUseCase(
      new EmailDeliveryMetricsService({
        repo: new EmailDeliveryMetricsRepository(database),
      })
    ),
    new GetTodaySnapshotUseCase(todaySnapshotService),
    new PruneDeadUploadsUseCase(new UploadRepository(database), storageHandler),
    createGetHeardAboutAnswersUseCase(database)
  );

  /**
   * @swagger
   * /api/ops/today:
   *   get:
   *     summary: Today scoreboard — targeted rows across acquisition, revenue, retention and health
   *     description: Internal endpoint locked to the ops owner. Composes already-instrumented sources into one server-scored snapshot cached for five minutes. Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Today snapshot payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/today', RequireOpsAccess, (req, res) =>
    controller.getTodaySnapshot(req, res)
  );

  /**
   * @swagger
   * /api/ops/metrics:
   *   get:
   *     summary: Aggregated request/outbound observability metrics
   *     description: Internal endpoint locked to the ops owner. Returns 404 for everyone else (we don't reveal that the dashboard exists).
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         required: false
   *         schema:
   *           type: string
   *           enum: [1h, 24h, 7d]
   *     responses:
   *       200:
   *         description: Metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/metrics', RequireOpsAccess, (req, res) =>
    controller.getMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/business/metrics:
   *   get:
   *     summary: Business metrics from Stripe-backed subscriptions
   *     description: Internal endpoint locked to the ops owner. Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Business metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/business/metrics', RequireOpsAccess, (req, res) =>
    controller.getBusinessMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/conversion/metrics:
   *   get:
   *     summary: Conversion volume, success rate and plan blocks from conversion events, failure reasons from the jobs table, plus funnel metrics from events
   *     description: Internal endpoint locked to the ops owner. Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Conversion metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/conversion/metrics', RequireOpsAccess, (req, res) =>
    controller.getConversionMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/showcase/populate:
   *   post:
   *     summary: Populate homepage showcase
   *     description: Fetches Notion blocks and APKG cards, caches them in the database for the homepage showcase section.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Showcase populated
   *       404:
   *         description: Not the ops owner
   */
  router.post('/api/ops/showcase/populate', RequireOpsAccess, (req, res) =>
    controller.populateShowcase(req, res)
  );

  /**
   * @swagger
   * /api/ops/showcase:
   *   delete:
   *     summary: Purge homepage showcase
   *     description: Deletes the cached showcase data. The homepage section hides when no data exists.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Showcase purged
   *       404:
   *         description: Not the ops owner
   */
  router.delete('/api/ops/showcase', RequireOpsAccess, (req, res) =>
    controller.purgeShowcase(req, res)
  );

  /**
   * @swagger
   * /api/ops/send-inactivity-warnings:
   *   post:
   *     summary: Send inactivity warning emails to dormant free accounts
   *     description: |
   *       Finds free users inactive for 6+ months and sends a deletion warning email.
   *       Exempt: patreon=true (lifetime) and active Stripe subscribers.
   *       Pass ?dryRun=false to send real emails; omit or pass ?dryRun=true to count candidates only.
   *       Run manually — do not put on a cron until signal is validated.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: dryRun
   *         schema:
   *           type: string
   *           enum: ['true', 'false']
   *         description: Defaults to true. Pass false to actually send emails.
   *     responses:
   *       200:
   *         description: Result with candidate count and dryRun flag
   *       404:
   *         description: Not the ops owner
   */
  router.post(
    '/api/ops/send-inactivity-warnings',
    RequireOpsAccess,
    (req, res) => controller.sendInactivityWarnings(req, res)
  );

  const confirmEmailNoticesController = new OpsConfirmEmailNoticesController(
    new SendConfirmEmailNoticesUseCase(
      new UnprovenPlanAccountsRepository(database),
      new SubscriptionRecoveryNotificationsRepository(database),
      getDefaultEmailService(),
      (email) => isLockedOutOfPlan(database, email),
      new JobLockRepository(database)
    )
  );

  /**
   * @swagger
   * /api/ops/send-confirm-email-notices:
   *   post:
   *     summary: Email unverified payers locked out of their own plan
   *     description: |
   *       Finds unverified accounts on the payer address of an active plan linked
   *       to nobody that the real ownership check locks out, and sends each
   *       one email, once ever, asking them to confirm their address.
   *       Pass ?dryRun=false to send; omit or pass ?dryRun=true to count only.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: dryRun
   *         schema:
   *           type: string
   *           enum: ['true', 'false']
   *         description: Defaults to true. Pass false to actually send emails.
   *     responses:
   *       200:
   *         description: Result with the count and dryRun flag
   *       404:
   *         description: Not the ops owner
   */
  router.post(
    '/api/ops/send-confirm-email-notices',
    RequireOpsAccess,
    (req, res) => confirmEmailNoticesController.send(req, res)
  );

  const confirmEmailFollowUpsController =
    new OpsConfirmEmailFollowUpsController(
      createSendConfirmEmailFollowUpsUseCase(database, getDefaultEmailService())
    );

  /**
   * @swagger
   * /api/ops/send-confirm-email-follow-ups:
   *   post:
   *     summary: Send locked-out payers a second email with a sign-in link
   *     description: |
   *       For each address that got the confirm email notice and is still
   *       locked out of its plan when the job runs, mints a single-use sign-in
   *       link for that account, valid for 7 days, and emails it once ever.
   *       Opening the link signs in and confirms the address.
   *       Pass ?dryRun=false to send; omit or pass ?dryRun=true to count only.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: dryRun
   *         schema:
   *           type: string
   *           enum: ['true', 'false']
   *         description: Defaults to true. Pass false to actually send emails.
   *     responses:
   *       200:
   *         description: Result with the count and dryRun flag
   *       404:
   *         description: Not the ops owner
   */
  router.post(
    '/api/ops/send-confirm-email-follow-ups',
    RequireOpsAccess,
    (req, res) => confirmEmailFollowUpsController.send(req, res)
  );

  const aiGiftReminderController = new OpsAiGiftReminderController(
    createSendAiGiftReminderUseCase(database, emailService)
  );

  /**
   * @swagger
   * /api/ops/send-ai-gift-reminder:
   *   post:
   *     summary: Remind gift holders that their free AI credits end soon
   *     description: |
   *       One email per account, once ever, to accounts with no plan whose
   *       free AI credits gift is still running and holds at least 50
   *       credits. Leaves out paying, opted out, suppressed and deleted
   *       accounts. Run by hand only.
   *       Omit dryRun or pass ?dryRun=true to count recipients and get a
   *       preview rendered for the signed-in ops account; pass ?dryRun=false
   *       to send. A send is refused after the gift has ended or while its
   *       switch is off.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: dryRun
   *         schema:
   *           type: string
   *           enum: ['true', 'false']
   *         description: Defaults to true. Pass false to actually send emails.
   *     responses:
   *       200:
   *         description: Recipient count, preview on a dry run, refusal reason if any
   *       404:
   *         description: Not the ops owner
   */
  router.post('/api/ops/send-ai-gift-reminder', RequireOpsAccess, (req, res) =>
    aiGiftReminderController.send(req, res)
  );

  /**
   * @swagger
   * /api/ops/delete-inactive-users:
   *   post:
   *     summary: Delete free accounts that ignored the inactivity warning
   *     description: |
   *       Deletes accounts that were warned 14+ days ago and still have not logged in
   *       since the warning. Exempt: patreon=true (lifetime) and active Stripe subscribers.
   *       Permanently removes the user and all their data (usage is snapshotted first).
   *       Pass ?dryRun=false to delete; omit or pass ?dryRun=true to count candidates only.
   *       Also runs as a daily background job, capped at 100 deletions per run.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: dryRun
   *         schema:
   *           type: string
   *           enum: ['true', 'false']
   *         description: Defaults to true. Pass false to actually delete accounts.
   *     responses:
   *       200:
   *         description: Result with candidate/deleted count and dryRun flag
   *       404:
   *         description: Not the ops owner
   */
  router.post('/api/ops/delete-inactive-users', RequireOpsAccess, (req, res) =>
    controller.deleteInactiveUsers(req, res)
  );

  /**
   * @swagger
   * /api/ops/prune-dead-uploads:
   *   post:
   *     summary: Delete uploads rows whose bucket object no longer exists
   *     description: |
   *       Manual, on-demand verification and override — the daily self-heal
   *       (deleteDeadUploadRowsInDatabase) already removes these rows automatically
   *       on a schedule. Use this between sweeps to spot-check a specific report or
   *       clear rows immediately instead of waiting for the next run.
   *       Lists the storage bucket once and removes uploads rows whose key has no
   *       object and is not a reserved-prefix key (mindmaps/, io-drafts/, assets/) —
   *       the dead rows the pre-#3881 orphan sweep left behind when it deleted the
   *       objects but not the rows. Owners of those rows see decks in their list that
   *       404 on download. Pass dryRun:false in the body to delete; omit it or pass
   *       dryRun:true to count the missing-key rows and return up to five sample keys.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     requestBody:
   *       required: false
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               dryRun: { type: boolean }
   *     responses:
   *       200:
   *         description: Dry-run count with sample keys, or the deleted-row count
   *       404:
   *         description: Not the ops owner
   */
  router.post('/api/ops/prune-dead-uploads', RequireOpsAccess, (req, res) =>
    controller.pruneDeadUploads(req, res)
  );

  /**
   * @swagger
   * /api/ops/grant-unclaimed-pass:
   *   post:
   *     summary: Claim an anonymous Day/Week pass to an account with a fresh window
   *     description: |
   *       Attaches an unclaimed anonymous_passes row to the account matching the
   *       given email and grants a user pass whose validity window starts now, so
   *       a buyer whose checkout redirect never returned still gets the full
   *       duration they paid for. Idempotent for the same account; 409 if the pass
   *       is already claimed by a different account. Internal endpoint locked to
   *       the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [anonymousPassId, email]
   *             properties:
   *               anonymousPassId: { type: integer }
   *               email: { type: string }
   *     responses:
   *       200:
   *         description: Pass granted — returns userId, kind, expiresAt
   *       400:
   *         description: Missing or invalid pass id or email
   *       404:
   *         description: Not the ops owner, or no pass/account found
   *       409:
   *         description: Pass already claimed by another account
   */
  router.post('/api/ops/grant-unclaimed-pass', RequireOpsAccess, (req, res) =>
    controller.grantUnclaimedPass(req, res)
  );

  /**
   * @swagger
   * /api/ops/set-block-id-identity:
   *   post:
   *     summary: Pin the "Match cards to their Notion blocks" option on an account
   *     description: |
   *       Stores block-id-identity=true in the account's card options so every
   *       future upload re-keys cards to their Notion blocks, whatever the
   *       browser sends; enabled=false removes the override so the user's own
   *       toggle applies again. Support uses it when a re-upload keeps
   *       duplicating a deck. Internal endpoint locked to the ops owner —
   *       returns 404 for everyone else.
   *     tags: [Ops]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [email, enabled]
   *             properties:
   *               email: { type: string }
   *               enabled: { type: boolean }
   *     responses:
   *       200:
   *         description: Override stored — returns userId and blockIdIdentity
   *       400:
   *         description: Missing or invalid email or enabled flag
   *       404:
   *         description: Not the ops owner, or no account for that email
   */
  router.post('/api/ops/set-block-id-identity', RequireOpsAccess, (req, res) =>
    controller.setBlockIdIdentity(req, res)
  );

  /**
   * @swagger
   * /api/ops/change-user-email:
   *   post:
   *     summary: Change an account's login email and re-link its subscriptions
   *     description: |
   *       Moves a user's login email to a new address, matched case-insensitively,
   *       and re-links their subscriptions' linked_email in the same transaction so
   *       the unlinked-subscription sweep does not cancel a paying user. Replaces the
   *       manual SQL run support did for lockout cases where the old inbox is lost.
   *       Does not touch subscriptions.email (the Stripe payer, possibly a different
   *       person), sends no confirmation emails, and does not sign the user out.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [currentEmail, newEmail]
   *             properties:
   *               currentEmail: { type: string }
   *               newEmail: { type: string }
   *     responses:
   *       200:
   *         description: Email changed — returns userId
   *       400:
   *         description: Missing or invalid current or new email
   *       404:
   *         description: Not the ops owner, or no account for the current email
   *       409:
   *         description: The new email is already taken, or matches the current one
   */
  router.post('/api/ops/change-user-email', RequireOpsAccess, (req, res) =>
    controller.changeUserEmail(req, res)
  );

  const deleteAccountController = new OpsDeleteAccountController(
    new DeleteAccountByEmailUseCase({
      accounts: new AccountDeletionPreviewRepository(database),
      entitlements: {
        hasActiveSubscription: (email) =>
          SubscriptionService.addressHoldsPlan(email),
        findActivePass: (userId, now) =>
          new UserPassRepository(database).findActive(userId, now),
      },
      billing: {
        cancelAllSubscriptions: async (email) => {
          await SubscriptionService.cancelEverySubscriptionAtAddress(email);
        },
      },
      appleTokens: {
        revokeForUser: async (userId) => {
          try {
            const refreshToken = await new OauthIdentitiesRepository(
              database
            ).findRefreshTokenByUserAndProvider(userId as UsersId, 'apple');
            if (refreshToken != null) {
              await opsAuthService.revokeAppleToken(refreshToken);
            }
          } catch (error) {
            console.error(
              '[ops] delete-user Apple token revocation failed',
              error
            );
          }
        },
      },
      deleter: new UserDeletionService(
        new UsersRepository(database),
        new StorageHandler(),
        new NotionRepository(database)
      ),
    })
  );

  /**
   * @swagger
   * /api/ops/delete-user:
   *   post:
   *     summary: Delete one account by email, with a dry-run preview first
   *     description: |
   *       Support's path for "please delete my account" when the person can't
   *       use /delete-account themselves. Runs the same steps as self-serve
   *       deletion: cancels every Stripe subscription (a failed cancel aborts),
   *       revokes the Apple token, then deletes through UserDeletionService.
   *       dryRun defaults to true and returns a summary. A real delete needs
   *       dryRun false and confirmEmail matching email; an account with an
   *       active subscription or pass also needs force true. The ops owner's own
   *       account is refused. Internal endpoint locked to the ops owner,
   *       returns 404 for everyone else.
   *     tags: [Ops]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [email]
   *             properties:
   *               email: { type: string }
   *               confirmEmail: { type: string }
   *               dryRun: { type: boolean, default: true }
   *               force: { type: boolean, default: false }
   *     responses:
   *       200:
   *         description: Preview summary (dryRun) or the deleted userId
   *       400:
   *         description: Missing email, or confirmEmail does not match
   *       404:
   *         description: Not the ops owner, or no account for that email
   *       409:
   *         description: Paid account without force, or the operator's own account
   *       502:
   *         description: Stripe cancel failed, nothing was deleted
   */
  router.post('/api/ops/delete-user', RequireOpsAccess, (req, res) =>
    deleteAccountController.deleteAccount(req, res)
  );

  /**
   * @swagger
   * /api/ops/performance/metrics:
   *   get:
   *     summary: Job-duration percentiles, status breakdown, and signup-country counts
   *     description: |
   *       Internal endpoint locked to the ops owner. Returns p50/p95/p99 job durations (24h and 7d) and the 20 slowest done jobs in the last 24h — both measure one run, jobs.started_at (stamped on create, restart and dispatch claim) to the last terminal update, skip rows with no started_at (finished before the column existed) and exclude MCP saves, which create and complete their job row in the same call (~1ms) and would otherwise drag the median down. The terminal-status counts for the last 24h DO still include MCP saves, so the done count exceeds the duration-sample count by the MCP volume. Also returns the signup-country breakdown for the last 7 days. Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Performance metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/performance/metrics', RequireOpsAccess, (req, res) =>
    controller.getPerformanceMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/return-rate/metrics:
   *   get:
   *     summary: Return-rate metrics for new identities, bucketed by the source of their first conversion
   *     description: |
   *       Internal endpoint locked to the ops owner. A "return" is a successful conversion at
   *       least 24 hours after an identity's first one, within 7, 14 or 30 days of it. Only
   *       identities old enough to have finished a window are counted for that window, and
   *       `eligible` gives that denominator overall and per source. Sources are the source of
   *       each identity's first conversion. The cohort is identities whose first conversion in
   *       the last 120 days falls in the last 90 (so no conversion between 120 and 90 days
   *       ago). Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Return-rate metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/return-rate/metrics', RequireOpsAccess, (req, res) =>
    controller.getReturnRateMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/mindmap/storage:
   *   get:
   *     summary: Mindmap image storage usage on S3
   *     description: |
   *       Internal endpoint locked to the ops owner. Returns total bytes and object count for all
   *       mindmap images under the mindmaps/ S3 prefix, plus a top-20 breakdown by user ID.
   *       Use this to gauge growth before deciding on per-user quotas. Returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Mindmap storage metrics payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/mindmap/storage', RequireOpsAccess, (req, res) =>
    controller.getMindmapStorageMetrics(req, res)
  );

  /**
   * @swagger
   * /api/ops/sync-stripe-subscriptions:
   *   post:
   *     summary: Sync subscriptions from Stripe into the database
   *     description: |
   *       Pulls every active Stripe subscription and upserts it into the subscriptions
   *       table, then reconciles each active DB row against Stripe (deactivating any
   *       that Stripe no longer reports active). Use this to provision a paying user
   *       whose subscription did not land via webhook. Runs in the background and
   *       returns immediately; watch the server logs for the result. Locked to the ops
   *       owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       202:
   *         description: Sync started in the background
   *       409:
   *         description: A sync is already running
   *       404:
   *         description: Not the ops owner
   */
  router.post(
    '/api/ops/sync-stripe-subscriptions',
    RequireOpsAccess,
    (req, res) => controller.syncStripeSubscriptions(req, res)
  );

  /**
   * @swagger
   * /api/ops/flags:
   *   get:
   *     summary: List runtime feature flags
   *     description: |
   *       Returns every flag in the feature_flags table along with the email of the
   *       admin who last toggled it. Flags are pre-seeded via migration — the UI
   *       only toggles existing flags, it does not create them. Returns 404 for
   *       everyone except the ops owner.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Array of feature flags
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/flags', RequireOpsAccess, (req, res) =>
    controller.listFeatureFlags(req, res)
  );

  /**
   * @swagger
   * /api/ops/flags/{key}:
   *   put:
   *     summary: Toggle a runtime feature flag
   *     description: |
   *       Updates value for the given flag key. 400 when the body value is not a
   *       boolean. 404 when the key does not exist — new flags get added via
   *       migration, not from the UI. Returns 404 for everyone except the ops
   *       owner.
   *     tags: [Ops]
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema: { type: string }
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [value]
   *             properties:
   *               value: { type: boolean }
   *     responses:
   *       200:
   *         description: Updated flag row
   *       400:
   *         description: Bad request
   *       404:
   *         description: Not the ops owner, or flag key not found
   */
  router.put('/api/ops/flags/:key', RequireOpsAccess, (req, res) =>
    controller.setFeatureFlag(req, res)
  );

  /**
   * @swagger
   * /api/ops/upload-funnel:
   *   get:
   *     summary: Upload-to-download funnel by stage
   *     description: |
   *       Returns distinct-identity counts for each upload-funnel stage
   *       (upload_started, conversion_succeeded, conversion_failed, deck_downloaded)
   *       keyed by user_id or anonymous_id, plus the true upload-to-download success
   *       rate. `by_origin` repeats the same stages and rates per signup_origin
   *       (attributed from the first_touch cookie), ordered by upload volume, so
   *       leaks can be read per acquisition source. Defaults to the last 30 days;
   *       pass ?window=7d|14d|30d|60d|90d.
   *       `signup_reliable` is false when the window starts before 2026-09-09 (when
   *       account_created became reliable); in that case the signup count and the
   *       download_to_signup rate undercount and should not be read as real.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['7d', '14d', '30d', '60d', '90d']
   *         description: Lookback window. Defaults to 30d.
   *     responses:
   *       200:
   *         description: Funnel payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/upload-funnel', RequireOpsAccess, (req, res) =>
    controller.getUploadFunnel(req, res)
  );

  /**
   * @swagger
   * /api/ops/cancel-funnel:
   *   get:
   *     summary: Cancel-flow funnel by stage
   *     description: |
   *       Returns event counts for each cancel-flow stage
   *       (subscription_cancel_started, subscription_cancelled).
   *       Defaults to the last 30 days; pass ?window=7d|14d|30d|60d|90d.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['7d', '14d', '30d', '60d', '90d']
   *         description: Lookback window. Defaults to 30d.
   *     responses:
   *       200:
   *         description: Cancel funnel payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/cancel-funnel', RequireOpsAccess, (req, res) =>
    controller.getCancelFunnel(req, res)
  );

  /**
   * @swagger
   * /api/ops/ai-usage:
   *   get:
   *     summary: AI spend and token usage aggregated from usage events
   *     description: |
   *       Returns Claude API cost and token totals for the window, broken down
   *       by product surface, by model, and by day. Sourced from the
   *       ai_usage_recorded event every Anthropic call site emits.
   *       Defaults to the last 30 days; pass ?window=7d|14d|30d|60d|90d.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['7d', '14d', '30d', '60d', '90d']
   *         description: Lookback window. Defaults to 30d.
   *     responses:
   *       200:
   *         description: AI usage payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/ai-usage', RequireOpsAccess, (req, res) =>
    controller.getAiUsage(req, res)
  );

  /**
   * @swagger
   * /api/ops/email-delivery:
   *   get:
   *     summary: Per-template email delivery and failure rates
   *     description: |
   *       Groups SendGrid delivery events by template category (delivered,
   *       bounce, dropped, blocked, deferred, spamreport, unsubscribe) over the
   *       window and reports a failure rate per category. Data accrues from the
   *       first deploy of the email_delivery_event tracking; earlier sends are
   *       not represented. Defaults to the last 30 days; pass
   *       ?window=7d|14d|30d|60d|90d.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         required: false
   *         schema:
   *           type: string
   *           enum: [7d, 14d, 30d, 60d, 90d]
   *     responses:
   *       200:
   *         description: Email delivery payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/email-delivery', RequireOpsAccess, (req, res) =>
    controller.getEmailDelivery(req, res)
  );

  /**
   * @swagger
   * /api/ops/growth/landing-page-yield:
   *   get:
   *     summary: Signups and paid conversions per landing page
   *     description: |
   *       Groups users by signup_origin and reports, per page, the number of
   *       signups in the window, how many became active subscribers, how many
   *       bought a pass, and the deduplicated paid conversion rate. Defaults to
   *       the last 30 days; pass ?window=7d|14d|30d|60d|90d.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['7d', '14d', '30d', '60d', '90d']
   *         description: Lookback window. Defaults to 30d.
   *     responses:
   *       200:
   *         description: Landing page yield payload
   *       404:
   *         description: Not the ops owner
   */
  router.get(
    '/api/ops/growth/landing-page-yield',
    RequireOpsAccess,
    (req, res) => controller.getLandingPageYield(req, res)
  );

  /**
   * @swagger
   * /api/ops/growth/heard-about:
   *   get:
   *     summary: Answers to where an account heard about 2anki
   *     description: |
   *       Counts by UTC month of the answer, signup country of the account and
   *       answer, plus the newest 200 written notes. A null source is a
   *       question closed without an answer.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Counts and notes
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/growth/heard-about', RequireOpsAccess, (req, res) =>
    controller.getHeardAboutAnswers(req, res)
  );

  /**
   * @swagger
   * /api/ops/growth/customer-signals:
   *   get:
   *     summary: First-party customer signal aggregated into one ranked list
   *     description: |
   *       Aggregates DB-resident customer signal — cancellation reasons and
   *       comments, deck-ready emoji feedback comments, failed-conversion
   *       reasons, and empty-back card counts — into a single list ranked by
   *       volume. Each row carries a pain-killer / money-multiplier / unknown
   *       bucket, and free-text sources return verbatim sample quotes. No user
   *       identity is joined. Defaults to the last 30 days; pass
   *       ?window=7d|14d|30d|60d|90d. Internal endpoint locked to the ops owner
   *       — returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['7d', '14d', '30d', '60d', '90d']
   *         description: Lookback window. Defaults to 30d.
   *     responses:
   *       200:
   *         description: Customer signals payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/growth/customer-signals', RequireOpsAccess, (req, res) =>
    controller.getCustomerSignals(req, res)
  );

  /**
   * @swagger
   * /api/ops/passes/unlock-monitor:
   *   get:
   *     summary: Completed pass payments reconciled against granted pass rows
   *     description: |
   *       Lists completed Day/Week pass checkout sessions from Stripe (the
   *       source of truth) over a rolling window and asserts each has a matching
   *       pass row — user_passes by payment intent, anonymous_passes by session
   *       id. Sessions younger than the grace window are counted as pending, not
   *       missing, so an in-flight webhook is not flagged. A missing row is a
   *       paid-but-not-unlocked buyer. Defaults to the last 7 days; pass
   *       ?window=1d|7d|14d|30d. Internal endpoint locked to the ops owner —
   *       returns 404 for everyone else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['1d', '7d', '14d', '30d']
   *         description: Lookback window. Defaults to 7d.
   *     responses:
   *       200:
   *         description: Pass unlock reconciliation payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/passes/unlock-monitor', RequireOpsAccess, (req, res) =>
    controller.getPassUnlockMonitor(req, res)
  );

  /**
   * @swagger
   * /api/ops/value-monitor:
   *   get:
   *     summary: Paying users who produced zero successful conversions in their paid window
   *     description: |
   *       For each Day/Week pass, claimed anonymous pass, and new subscription in
   *       a rolling window, counts the conversion successes, downloads, and
   *       failures inside that unit's own paid window. Splits each group into
   *       with-value, zero-value-tried (failures but no success/download — the
   *       urgent case), and zero-value-never-tried. Rows list only the zero-value
   *       units by numeric user id; no emails are returned. Unclaimed anonymous
   *       passes cannot be linked to a user, so they are reported as an honest
   *       count only. Defaults to the last 7 days; pass ?window=1d|7d|14d|30d.
   *       Internal endpoint locked to the ops owner — returns 404 for everyone
   *       else.
   *     tags: [Ops]
   *     parameters:
   *       - in: query
   *         name: window
   *         schema:
   *           type: string
   *           enum: ['1d', '7d', '14d', '30d']
   *         description: Lookback window. Defaults to 7d.
   *     responses:
   *       200:
   *         description: Paid value monitor payload
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/value-monitor', RequireOpsAccess, (req, res) =>
    controller.getPaidValueMonitor(req, res)
  );

  /**
   * @swagger
   * /api/ops/subscriptions/orphaned:
   *   get:
   *     summary: List active subscriptions with no account receiving premium
   *     description: |
   *       Returns active subscriptions whose paid email, linked email, and Stripe
   *       customer id match no 2anki account, so the payer is not getting premium.
   *       Read-only preview — sends nothing. Internal endpoint locked to the ops
   *       owner — returns 404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Orphan count and list
   *       404:
   *         description: Not the ops owner
   */
  router.get('/api/ops/subscriptions/orphaned', RequireOpsAccess, (req, res) =>
    controller.getOrphanedSubscriptions(req, res)
  );

  /**
   * @swagger
   * /api/ops/subscriptions/reconcile:
   *   post:
   *     summary: Email orphaned subscribers a recovery path
   *     description: |
   *       Finds active subscriptions with no account receiving premium and emails
   *       each payer how to connect their subscription — register with the paid
   *       email, or link from an existing account. Idempotent: an email address
   *       notified within the last 14 days is skipped. Never auto-creates or
   *       auto-links accounts. Internal endpoint locked to the ops owner — returns
   *       404 for everyone else.
   *     tags: [Ops]
   *     responses:
   *       200:
   *         description: Summary with found, emailed, skippedRecentlyNotified, skippedNoEmail
   *       404:
   *         description: Not the ops owner
   */
  router.post(
    '/api/ops/subscriptions/reconcile',
    RequireOpsAccess,
    (req, res) => controller.reconcileOrphanedSubscriptions(req, res)
  );

  return router;
};

export default OpsRouter;
