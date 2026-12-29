import type { Knex } from 'knex';
import Docker from 'dockerode';

import { scheduleAnkifyReaper } from '../lib/ankify/jobs/scheduleAnkifyReaper';
import { registerSchedulerTimer } from '../lib/scheduling/timerRegistry';
import { scheduleImportJobReaper } from '../usecases/apkg/scheduleImportJobReaper';
import JobRepository from '../data_layer/JobRepository';
import { scheduleAnkifyPolling } from '../lib/ankify/jobs/scheduleAnkifyPolling';
import { RacService } from '../services/ankify/RacService';
import { AnkifyClientsRepository } from '../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySessionTokensRepository } from '../data_layer/ankify/AnkifySessionTokensRepository';
import { AnkifyExportSchedulesRepository } from '../data_layer/ankify/AnkifyExportSchedulesRepository';
import { AnkifyExportScheduler } from '../services/ankify/AnkifyExportScheduler';
import { ExportReviewDataToNotionUseCase } from '../usecases/ankify/ExportReviewDataToNotionUseCase';
import { SyncNotionPageToRacUseCase } from '../usecases/ankify/SyncNotionPageToRacUseCase';
import { AnkifyNotionSubscriptionsRepository } from '../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncMappingsRepository } from '../data_layer/ankify/AnkifySyncMappingsRepository';
import { AnkifySyncConflictsRepository } from '../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifySyncLogsRepository } from '../data_layer/ankify/AnkifySyncLogsRepository';
import { ankiConnectFactory } from '../services/ankify/buildAnkiConnectClient';
import { notionBlockChildrenFetcherFactory } from '../services/ankify/notionBlockChildrenFetcher';
import { buildNotionExportClient } from '../services/ankify/buildNotionExportClient';
import { buildNotionPageMetaFetcher } from '../services/ankify/buildNotionPageMetaFetcher';
import { makeAnkifyTemplateOverridesProvider } from '../services/ankify/templateOverrides';
import SettingsRepository from '../data_layer/SettingsRepository';
import { UnsupportedNotionBlockRepository } from '../data_layer/UnsupportedNotionBlockRepository';
import NotionRepository from '../data_layer/NotionRespository';
import NotionTopLevelPagesRepository from '../data_layer/NotionTopLevelPagesRepository';
import BlocksCacheRepository from '../data_layer/BlocksCacheRepository';
import {
  NotionService,
  TOP_LEVEL_PAGES_STALE_AFTER_MS,
} from '../services/NotionService/NotionService';
import { setAnkifyExportScheduler } from '../lib/ankify/scheduler/instance';
import UsersRepository from '../data_layer/UsersRepository';
import { getDefaultEmailService } from '../services/EmailService/EmailService';
import { MarkNotionTokenInvalidUseCase } from '../usecases/notion/MarkNotionTokenInvalidUseCase';
import { RestartStoppedAnkifyClientUseCase } from '../usecases/ankify/RestartStoppedAnkifyClientUseCase';
import {
  JobLockRepository,
  MAX_HELD_EXPORT_LOCKS,
  SessionLockSlots,
} from '../data_layer/JobLockRepository';
import SubscriptionService from '../services/SubscriptionService';

export const bootstrapBackgroundJobs = async (database: Knex) => {
  if (process.env.INSTANCE_ID === 'singapore') {
    return;
  }

  const ankifyRepo = new AnkifyClientsRepository(database);
  const ankifySessionTokensRepo = new AnkifySessionTokensRepository(database);
  const ankifyRac = new RacService(
    ankifyRepo,
    new Docker(),
    ankifySessionTokensRepo
  );
  registerSchedulerTimer(scheduleAnkifyReaper(ankifyRac));
  registerSchedulerTimer(scheduleImportJobReaper(new JobRepository(database)));

  const schedulesRepo = new AnkifyExportSchedulesRepository(database);
  const notionRepo = new NotionRepository(database);
  const exportUseCase = new ExportReviewDataToNotionUseCase(
    ankifyRepo,
    notionRepo,
    ankiConnectFactory,
    buildNotionExportClient
  );
  const scheduler = new AnkifyExportScheduler(
    schedulesRepo,
    exportUseCase,
    new JobLockRepository(database, new SessionLockSlots(MAX_HELD_EXPORT_LOCKS))
  );
  setAnkifyExportScheduler(scheduler);
  const recovered = await scheduler.recoverAll();
  console.info(`Ankify scheduler recovered ${recovered} schedule(s)`);

  const subscriptionsRepo = new AnkifyNotionSubscriptionsRepository(database);
  const mappingsRepo = new AnkifySyncMappingsRepository(database);
  const conflictsRepo = new AnkifySyncConflictsRepository(database);
  const logsRepo = new AnkifySyncLogsRepository(database);
  const syncUseCase = new SyncNotionPageToRacUseCase(
    ankifyRepo,
    mappingsRepo,
    conflictsRepo,
    subscriptionsRepo,
    logsRepo,
    notionRepo,
    ankiConnectFactory,
    notionBlockChildrenFetcherFactory,
    (token) => buildNotionPageMetaFetcher(token),
    undefined,
    (owner: number) =>
      new MarkNotionTokenInvalidUseCase(
        notionRepo,
        new UsersRepository(database),
        getDefaultEmailService()
      ).execute(owner, 'ankify'),
    makeAnkifyTemplateOverridesProvider(new SettingsRepository(database)),
    undefined,
    new UnsupportedNotionBlockRepository(database)
  );
  const topLevelPagesRepo = new NotionTopLevelPagesRepository(database);
  const blocksCacheRepo = new BlocksCacheRepository(database);
  const notionServiceForRefresh = new NotionService(
    notionRepo,
    topLevelPagesRepo,
    blocksCacheRepo
  );
  const restartStoppedClient = new RestartStoppedAnkifyClientUseCase(
    ankifyRepo,
    subscriptionsRepo,
    new UsersRepository(database),
    (email) => SubscriptionService.getUserActiveSubscriptions(email),
    ankifyRac,
    new JobLockRepository(database),
    process.env.AUTO_SYNC_PRODUCT_ID ?? ''
  );
  const pollingHandle = scheduleAnkifyPolling(subscriptionsRepo, syncUseCase, {
    restartStoppedClient: (owner, subscriptionId) =>
      restartStoppedClient.execute(owner, subscriptionId),
    refreshTopLevelPagesForOwner: async (owner) => {
      const newest = await topLevelPagesRepo.newestCachedAt(owner);
      if (
        newest &&
        Date.now() - newest.getTime() < TOP_LEVEL_PAGES_STALE_AFTER_MS
      ) {
        return;
      }
      await notionServiceForRefresh.refreshTopLevelPagesCache(owner);
    },
  });
  registerSchedulerTimer(pollingHandle);
  console.info('Ankify polling worker scheduled');
};
