import fs from 'node:fs';
import StorageHandler from '../../StorageHandler';
import type { Knex } from 'knex';
import NotionAPIWrapper from '../../../../services/NotionService/NotionAPIWrapper';
import JobRepository from '../../../../data_layer/JobRepository';
import UsersRepository from '../../../../data_layer/UsersRepository';
import UploadRepository from '../../../../data_layer/UploadRespository';
import SettingsRepository from '../../../../data_layer/SettingsRepository';
import ParserRulesRepository from '../../../../data_layer/ParserRulesRepository';
import {
  CheckMonthlyCardLimitUseCase,
  MONTHLY_CARD_LIMIT,
  MonthlyLimitError,
} from '../../../../usecases/users/CheckMonthlyCardLimitUseCase';
import { CreateJobWorkSpaceUseCase } from '../../../../usecases/jobs/CreateJobWorkSpaceUseCase';
import { CreateFlashcardsForJobUseCase } from '../../../../usecases/jobs/CreateFlashcardsForJobUseCase';
import { SetJobFailedUseCase } from '../../../../usecases/jobs/SetJobFailedUseCase';
import { persistJobFailureWithRetry } from './persistJobFailureWithRetry';
import { BuildDeckForJobUseCase } from '../../../../usecases/jobs/BuildDeckForJobUseCase';
import {
  CompleteJobUseCase,
  type CompleteJobOutcome,
} from '../../../../usecases/jobs/CompleteJobUseCase';
import { createJobCompletionStore } from '../../../../data_layer/createJobCompletionStore';
import { buildConversionReport } from '../../../../services/NotionService/helpers/buildConversionReport';
import { countDuplicateGuids } from '../../../anki/countDuplicateGuids';
import { NotifyUserUseCase } from '../../../../usecases/jobs/NotifyUserUseCase';
import {
  notionEmptyDeckReasonMessage,
  isColumnsAmbiguousError,
  isNotionUnauthorizedError,
  jobFailureReasonCode,
  jobFailureReasonFromError,
} from '../../../../usecases/jobs/jobFailureReason';
import { PythonExitError } from '../../../anki/buildPythonExitError';
import { scrubPythonRawOutputTail } from '../../../anki/redactPythonOutput';
import { EmptyDeckError } from '../../../../usecases/jobs/EmptyDeckError';
import { NotionDatabaseColumnsError } from '../../../../services/NotionService/helpers/NotionDatabaseColumnsError';
import {
  ConversionRuleScoresRepository,
  type ConversionScoreSource,
} from '../../../../data_layer/ConversionRuleScoresRepository';
import { scoreCandidateDeck } from '../../../parser/scoreCandidateDeck';
import type { InducedRescue } from '../../../parser/induction/candidateRules';
import { track } from '../../../../services/events/track';
import {
  signedInWallArmProps,
  type SignedInWallArm,
} from '../../../upload/signedInWallArm';
import NotionRepository from '../../../../data_layer/NotionRespository';
import { getDefaultEmailService } from '../../../../services/EmailService/EmailService';
import { MarkNotionTokenInvalidUseCase } from '../../../../usecases/notion/MarkNotionTokenInvalidUseCase';
import { UnsupportedNotionBlockRepository } from '../../../../data_layer/UnsupportedNotionBlockRepository';
import { ConversionOutputStatsRepository } from '../../../../data_layer/ConversionOutputStatsRepository';
import { truncateDecksToCardLimit } from '../../../parser/truncateDecksToCardLimit';
import { MonthlyLimitPartial } from '../../../../services/NotionService/helpers/conversionTruncation';
import { toCardCountBucket } from '../../../analytics/cardCountBucket';
import { startOfNextMonthUtc } from '../../../User/startOfMonthUtc';
import type { ConversionWorkerRequest } from '../../../conversionRequestTypes';
import { errorName } from '../../../log/errorName';
import { errorWithoutObjectIds } from '../../../log/errorWithoutObjectIds';

type ConversionSource = 'notion' | 'upload' | 'google_drive';

const MAX_LIMIT_BUILDS = 6;

export function toConversionSource(type?: string): ConversionSource {
  if (type === 'google_drive') return 'google_drive';
  if (type === 'page') return 'notion';
  return 'upload';
}

export interface ConversionLogFields {
  jobDbId: string | number;
  requestId?: string;
}

export function conversionLogPrefix(fields: ConversionLogFields): string {
  return `[conversion] job=${fields.jobDbId} request=${fields.requestId ?? 'none'}`;
}

interface ConversionRequest extends ConversionWorkerRequest {
  api: NotionAPIWrapper;
}

function toAnonymousId(anonId?: string): string | null {
  return typeof anonId === 'string' && anonId.length > 0 ? anonId : null;
}

async function recordUnsupportedBlocks(
  database: Knex,
  types: string[],
  logPrefix: string
): Promise<void> {
  if (types == null || types.length === 0) {
    return;
  }
  try {
    await new UnsupportedNotionBlockRepository(database).record(types);
  } catch (error) {
    console.error(`${logPrefix} failed to record unsupported blocks`, error);
  }
}

type ConvertOutputSource =
  | 'convert:page'
  | 'convert:database'
  | 'convert:conversion'
  | 'convert:google_drive'
  | 'convert:dropbox';

function toConvertOutputSource(type?: string): ConvertOutputSource {
  if (type === 'page') return 'convert:page';
  if (type === 'database') return 'convert:database';
  if (type === 'google_drive') return 'convert:google_drive';
  if (type === 'dropbox') return 'convert:dropbox';
  return 'convert:conversion';
}

async function recordConversionOutputStats(
  database: Knex,
  type: string | undefined,
  delta: { decks: number; cards: number; emptyBack: number },
  logPrefix: string
): Promise<void> {
  try {
    await new ConversionOutputStatsRepository(database).record(
      toConvertOutputSource(type),
      delta
    );
  } catch (error) {
    console.error(
      `${logPrefix} failed to record conversion output stats`,
      error
    );
  }
}

// The score's entry point, which is finer-grained than toConversionSource above:
// that helper maps only 'page' to notion, so a database or a generic conversion
// job — both Notion — land in 'upload'. Changing it would move existing funnel
// numbers, so the score gets its own mapping rather than a silent redefinition.
function toScoreSource(type?: string): ConversionScoreSource {
  if (type === 'google_drive') return 'google_drive';
  if (type === 'dropbox') return 'dropbox';
  if (type === 'page' || type === 'database' || type === 'conversion') {
    return 'notion';
  }
  return 'upload';
}

// The Notion API path never runs Claude — CreateFlashcardsForJobUseCase walks
// blocks through BlockHandler — so the engine is always the parser here.
async function recordDeckScore(
  database: Knex,
  entry: {
    owner: string;
    type?: string;
    decks: { cards: { name: string; back: string; cloze?: boolean }[] }[];
    cardCount: number;
    // Set only when the empty-deck rescue ran a candidate loop. It carries the
    // winning (or best-attempted) structure and that candidate's own score, so
    // the corpus says which rule rescues Notion, whether it shipped or fell
    // below the floor, and — for a rejected rescue — the shape of the deck the
    // induction actually judged rather than the empty deck that ships.
    induced?: InducedRescue;
  },
  logPrefix: string
): Promise<void> {
  const ownerId = Number(entry.owner);
  const induced = entry.induced;
  try {
    await new ConversionRuleScoresRepository(database).record({
      owner: Number.isFinite(ownerId) ? ownerId : null,
      source: toScoreSource(entry.type),
      engine: 'parser',
      inputFormat: 'notion',
      rule: induced?.rule ?? entry.type ?? 'unknown',
      wasFallback: induced != null,
      outcome:
        induced?.outcome ?? (entry.cardCount > 0 ? 'shipped' : 'no_cards'),
      // A rejected rescue records the rejected candidate's own score; otherwise
      // docChars is 0, because Notion cards come from blocks, not a source
      // document, so coverage and density report 0 rather than a made-up
      // denominator.
      score:
        induced?.score ??
        scoreCandidateDeck(
          entry.decks.flatMap((d) => d.cards),
          0
        ),
    });
  } catch (error) {
    console.error(`${logPrefix} failed to record deck score`, error);
  }
}

async function recordConversionTelemetry(
  database: Knex,
  telemetry: {
    type: string | undefined;
    unsupportedBlockTypes: string[];
    stats: { decks: number; cards: number; emptyBack: number };
  },
  logPrefix: string
): Promise<void> {
  await recordUnsupportedBlocks(
    database,
    telemetry.unsupportedBlockTypes,
    logPrefix
  );
  await recordConversionOutputStats(
    database,
    telemetry.type,
    telemetry.stats,
    logPrefix
  );
}

export function trackConversionFailed(
  owner: string,
  anonId: string | undefined,
  type: string | undefined,
  signupOrigin: string | null,
  reasonProps: Record<string, unknown>
): void {
  track('conversion_failed', {
    userId: Number.isFinite(Number(owner)) ? Number(owner) : null,
    anonymousId: toAnonymousId(anonId),
    props: {
      source: toConversionSource(type),
      signup_origin: signupOrigin,
      ...reasonProps,
    },
  });
}

function trackCardLimitPaywall(
  owner: string,
  anonId: string | undefined,
  type: string | undefined,
  wallSplitArm: SignedInWallArm
): void {
  track('paywall_shown', {
    userId: Number.isFinite(Number(owner)) ? Number(owner) : null,
    anonymousId: toAnonymousId(anonId),
    props: {
      source: toConversionSource(type),
      kind: 'card_count',
      ...signedInWallArmProps(wallSplitArm),
    },
  });
}

function trackWallSplitExposure(
  owner: string,
  type: string | undefined,
  arm: SignedInWallArm,
  outcome: 'partial' | 'wall'
): void {
  if (arm === 'off') {
    return;
  }
  track('signed_in_wall_split_exposed', {
    userId: Number(owner),
    props: {
      wall_split_arm: arm,
      outcome,
      source: toScoreSource(type),
    },
  });
}

async function discardBuiltDeck(
  storage: StorageHandler,
  uploadRepository: UploadRepository,
  owner: string | number,
  key: string,
  logPrefix: string
): Promise<void> {
  try {
    await storage.delete(key);
    await uploadRepository.deleteUpload(Number(owner), key);
  } catch (error) {
    console.error(`${logPrefix} failed to discard an uncounted deck`, error);
  }
}

async function replaceEarlierDecksOfPage(
  storage: StorageHandler,
  uploadRepository: UploadRepository,
  pageId: string,
  owner: string | number,
  keptKey: string,
  logPrefix: string
): Promise<void> {
  let earlierDecks: { key: string }[];
  try {
    earlierDecks = await uploadRepository.findAllByObjectIdAndOwner(
      pageId,
      Number(owner)
    );
  } catch (error) {
    console.error(
      `${logPrefix} failed to find earlier decks of the page`,
      error
    );
    return;
  }
  for (const earlier of earlierDecks) {
    if (earlier.key === keptKey) {
      continue;
    }
    try {
      await storage.delete(earlier.key);
      await uploadRepository.deleteUpload(Number(owner), earlier.key);
    } catch (error) {
      console.error(`${logPrefix} failed to remove an earlier deck`, {
        name: errorName(error),
      });
    }
  }
}

export default async function performConversion(
  database: Knex,
  {
    title,
    api,
    id,
    owner,
    isPaying,
    type,
    jobDbId,
    frontField,
    backField,
    rescueRule,
    anonId,
    signupOrigin,
    requestId,
    wallSplitArm: queuedWallSplitArm,
    client,
  }: ConversionRequest
) {
  const wallSplitArm: SignedInWallArm = queuedWallSplitArm ?? 'off';
  const logPrefix = conversionLogPrefix({ jobDbId, requestId });
  api.logPrefix = logPrefix;
  const startedAt = Date.now();
  console.info(`${logPrefix} started`);
  const resolvedSignupOrigin = signupOrigin ?? null;

  const storage = new StorageHandler();
  const jobRepository = new JobRepository(database);
  const usersRepository = new UsersRepository(database);
  const settingsRepository = new SettingsRepository(database);
  const parserRulesRepository = new ParserRulesRepository(database);

  let workspaceLocation: string | undefined;

  try {
    const createWorkSpace = new CreateJobWorkSpaceUseCase(
      jobRepository,
      settingsRepository,
      parserRulesRepository
    );
    const { ws, exporter, settings, bl, rules } = await createWorkSpace.execute(
      { api, id, owner, jobRepository, isPaying }
    );
    workspaceLocation = ws.location;

    const createFlashcards = new CreateFlashcardsForJobUseCase(jobRepository);
    const decks = await createFlashcards.execute({
      bl,
      id,
      owner,
      rules,
      settings,
      type,
      frontField,
      backField,
      rescueRule,
    });
    if (!decks || decks.length === 0) {
      const setJobFailed = new SetJobFailedUseCase(jobRepository);
      await setJobFailed.execute(
        id,
        owner,
        'No decks created, please try again or contact support with' +
          id +
          '.' +
          String(jobDbId)
      );
      trackConversionFailed(owner, anonId, type, resolvedSignupOrigin, {
        reason: 'no_decks_created',
      });
      return;
    }

    const cardCount = decks.reduce((acc, d) => acc + d.cards.length, 0);
    // Recorded before the empty-deck return so a zero-card Notion conversion
    // still lands a row; without the failures the baseline is only the wins.
    await recordDeckScore(
      database,
      {
        owner,
        type,
        decks,
        cardCount,
        induced: bl.inducedRule,
      },
      logPrefix
    );
    if (cardCount === 0) {
      const emptyReason = bl.emptyDeckReason();
      const rescueCandidates = bl.rescueCandidates;
      const setJobFailed = new SetJobFailedUseCase(jobRepository);
      await setJobFailed.execute(
        id,
        owner,
        notionEmptyDeckReasonMessage(emptyReason),
        { rescue_candidates: rescueCandidates }
      );
      trackConversionFailed(owner, anonId, type, resolvedSignupOrigin, {
        reason: 'empty_deck',
        empty_reason: emptyReason,
        rescue_offered: rescueCandidates.map((candidate) => candidate.rule),
        blocks_seen: bl.blocksSeen,
        forbidden_block_count: api.forbiddenBlockCount,
        truncated: bl.truncation != null,
        back_fetch_failed_count: bl.backFetchFailedCount,
      });
      return;
    }

    const checkMonthlyLimit = new CheckMonthlyCardLimitUseCase(usersRepository);
    const refuseAtMonthlyLimit = async (refusal: {
      cards_used: number;
      limit: number;
      reset_on: string;
    }) => {
      const setJobFailed = new SetJobFailedUseCase(jobRepository);
      const payload = JSON.stringify({
        code: 'monthly_limit',
        cards_used: refusal.cards_used,
        limit: refusal.limit,
        reset_on: refusal.reset_on,
      });
      await setJobFailed.execute(id, owner, payload);
      trackConversionFailed(owner, anonId, type, resolvedSignupOrigin, {
        reason: 'monthly_limit',
        cards_used: refusal.cards_used,
        limit: refusal.limit,
      });
    };
    let cardLimitPartial: MonthlyLimitPartial | undefined;
    const fitDecksToMonthlyLimit = async (
      candidateCardCount: number
    ): Promise<'fits' | 'refused'> => {
      try {
        await checkMonthlyLimit.execute({
          userId: owner,
          candidateCardCount,
          isPaying,
        });
        return 'fits';
      } catch (error) {
        if (!(error instanceof MonthlyLimitError)) {
          throw error;
        }
        const remaining = error.remaining;
        const cutAtDeckCap = error.deck_cap != null;
        // While the signed-in wall split runs, the wall arm is refused with
        // cards still left, the way everyone is once none are left.
        const refuseForSplit =
          remaining > 0 && wallSplitArm === 'wall' && !cutAtDeckCap;
        if (remaining > 0 && !cutAtDeckCap && cardLimitPartial == null) {
          trackWallSplitExposure(
            owner,
            type,
            wallSplitArm,
            refuseForSplit ? 'wall' : 'partial'
          );
        }
        if (remaining === 0 || refuseForSplit) {
          await refuseAtMonthlyLimit(error);
          if (refuseForSplit) {
            trackCardLimitPaywall(owner, anonId, type, wallSplitArm);
          }
          return 'refused';
        }
        const { delivered, heldBack } = truncateDecksToCardLimit(
          decks,
          remaining
        );
        cardLimitPartial = {
          cardsDelivered: delivered,
          cardsHeldBack: heldBack + (cardLimitPartial?.cardsHeldBack ?? 0),
          limit: error.limit,
          resetOn: error.reset_on,
          ...(cutAtDeckCap ? { deckCap: error.remaining } : {}),
        };
        return 'fits';
      }
    };

    if ((await fitDecksToMonthlyLimit(cardCount)) === 'refused') {
      return;
    }

    const uploadRepository = new UploadRepository(database);
    const buildDeck = new BuildDeckForJobUseCase(
      jobRepository,
      uploadRepository
    );
    const completeJob = new CompleteJobUseCase(
      createJobCompletionStore(database)
    );
    let deliveredCardCount = cardCount;
    let built: Awaited<ReturnType<BuildDeckForJobUseCase['execute']>>;
    let completion: CompleteJobOutcome;
    const discard = (key: string) =>
      discardBuiltDeck(storage, uploadRepository, owner, key, logPrefix);
    // A free deck is counted only if it still fits the month, on every attempt,
    // so parallel conversions cannot pass the limit together. Each lost attempt
    // means another conversion counted cards, and the month only fills up, so
    // the loop ends with a deck that fits, or a refusal once nothing is left
    // or after MAX_LIMIT_BUILDS builds, so a busy month cannot keep it building.
    for (let attempt = 1; ; attempt += 1) {
      deliveredCardCount = cardLimitPartial
        ? cardLimitPartial.cardsDelivered
        : cardCount;
      built = await buildDeck.execute({
        bl,
        exporter,
        decks,
        ws,
        settings,
        storage,
        id,
        owner,
        type,
        isPaying,
      });
      try {
        completion = await completeJob.execute(
          id,
          owner,
          deliveredCardCount,
          bl.truncation,
          bl.droppedAssetCount,
          bl.guessedColumnMapping,
          cardLimitPartial,
          bl.resolvedDatabasePath,
          bl.unsupportedBlockTypeCounts
            ? Object.fromEntries(bl.unsupportedBlockTypeCounts)
            : undefined,
          bl.inducedRule?.outcome === 'rescue_shipped'
            ? bl.inducedRule.rule
            : undefined,
          api.forbiddenBlockCount,
          buildConversionReport({
            blocksSeen: bl.blocksSeen,
            cardsCreated: deliveredCardCount,
            emptyBackCount: bl.emptyBackCount,
            backFetchFailedCount: bl.backFetchFailedCount,
            cherrySkippedCount: bl.cherrySkippedCount,
            droppedImageAssetCount: bl.droppedImageAssetCount,
            droppedAudioAssetCount: bl.droppedAudioAssetCount,
            droppedFileAssetCount: bl.droppedFileAssetCount,
            oversizedAssetCount: bl.oversizedAssetCount,
            forbiddenBlockCount: api.forbiddenBlockCount,
            unsupportedBlockTypeCounts: bl.unsupportedBlockTypeCounts,
            truncation: bl.truncation,
            apkgSizeMegabytes: built.size,
            duplicateGuidCount: countDuplicateGuids(ws.location),
            rowPagesSkipped: bl.resolvedDatabasePath?.rowPagesSkipped,
          }),
          bl.oversizedAssetCount,
          isPaying ? undefined : MONTHLY_CARD_LIMIT
        );
      } catch (error) {
        await discard(built.key);
        throw error;
      }
      if (completion !== 'over_limit') {
        break;
      }
      console.info(
        `${logPrefix} card limit reached by another conversion attempt=${attempt} cards=${deliveredCardCount}`
      );
      await discard(built.key);
      if (attempt >= MAX_LIMIT_BUILDS) {
        const usage = await usersRepository.getCardUsage(owner);
        await refuseAtMonthlyLimit({
          cards_used: usage.cards_used,
          limit: MONTHLY_CARD_LIMIT,
          reset_on: startOfNextMonthUtc(new Date()).toISOString(),
        });
        return;
      }
      if ((await fitDecksToMonthlyLimit(deliveredCardCount)) === 'refused') {
        return;
      }
    }
    const { size, key, apkg } = built;
    if (completion !== 'completed') {
      console.info(`${logPrefix} completion skipped reason=${completion}`);
      if (completion === 'cancelled' || completion === 'deleted') {
        await discard(key);
      }
      return;
    }
    await replaceEarlierDecksOfPage(
      storage,
      uploadRepository,
      id,
      owner,
      key,
      logPrefix
    );

    void recordConversionTelemetry(
      database,
      {
        type,
        unsupportedBlockTypes: bl.unsupportedBlockTypes,
        stats: {
          decks: decks.length,
          cards: deliveredCardCount,
          emptyBack: bl.emptyBackCount,
        },
      },
      logPrefix
    );

    if (cardLimitPartial) {
      const paywallArm =
        cardLimitPartial.deckCap == null ? wallSplitArm : 'off';
      trackCardLimitPaywall(owner, anonId, type, paywallArm);
    }

    const userId = Number.isFinite(Number(owner)) ? Number(owner) : null;
    track('conversion_succeeded', {
      userId,
      anonymousId: toAnonymousId(anonId),
      props: {
        source: toConversionSource(type),
        card_count_bucket: toCardCountBucket(deliveredCardCount),
        signup_origin: resolvedSignupOrigin,
        back_fetch_failed_count: bl.backFetchFailedCount ?? 0,
        ...(client ? { client } : {}),
        ...(cardLimitPartial
          ? {
              card_limit_partial: true,
              cards_held_back: cardLimitPartial.cardsHeldBack,
            }
          : {}),
      },
    });
    console.info(
      `${logPrefix} completed cards=${deliveredCardCount} back_fetch_failed=${bl.backFetchFailedCount ?? 0} duration_ms=${Date.now() - startedAt}`
    );

    await new NotifyUserUseCase(usersRepository).execute({
      owner,
      rules,
      size,
      key,
      deckName: title,
      apkg,
      cardCount: deliveredCardCount,
    });
  } catch (error) {
    if (error instanceof PythonExitError) {
      console.error(`${logPrefix} python crash`, {
        kind: error.kind,
        code: error.code,
        rawOutput: scrubPythonRawOutputTail(error.rawOutput),
      });
    } else {
      console.error(`${logPrefix} failed`, {
        error: errorWithoutObjectIds(error),
      });
    }
    if (isNotionUnauthorizedError(error)) {
      const ownerNum = Number(owner);
      if (Number.isFinite(ownerNum)) {
        try {
          const notionRepo = new NotionRepository(database);
          await new MarkNotionTokenInvalidUseCase(
            notionRepo,
            new UsersRepository(database),
            getDefaultEmailService()
          ).execute(ownerNum, 'conversion');
        } catch (markError) {
          console.error(`${logPrefix} failed to mark notion token invalid`, {
            error: markError,
          });
        }
      }
    }
    const failedJob = new SetJobFailedUseCase(jobRepository);
    await persistJobFailureWithRetry(
      () => failedJob.execute(id, owner, jobFailureReasonFromError(error, id)),
      { logContext: logPrefix }
    );
    trackConversionFailed(owner, anonId, type, resolvedSignupOrigin, {
      reason: jobFailureReasonCode(error),
    });
    const isExpectedUserState =
      error instanceof EmptyDeckError ||
      error instanceof NotionDatabaseColumnsError ||
      isColumnsAmbiguousError(error) ||
      isNotionUnauthorizedError(error);
    if (isExpectedUserState) {
      console.info(
        `${logPrefix} user-input state kind=${error instanceof Error ? error.name : 'unknown'}`
      );
    }
  } finally {
    if (workspaceLocation != null) {
      try {
        fs.rmSync(workspaceLocation, { recursive: true, force: true });
      } catch (cleanupError) {
        console.error(`${logPrefix} workspace cleanup failed`, {
          name: errorName(cleanupError),
          code: (cleanupError as NodeJS.ErrnoException)?.code,
        });
      }
    }
  }
}
