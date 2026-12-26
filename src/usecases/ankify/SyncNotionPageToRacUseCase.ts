import crypto from 'node:crypto';
import {
  downloadMediaOrSkip,
  isRemoteFetchTimeout,
} from '../../services/NotionService/helpers/downloadMediaOrSkip';
import { RemoteMediaDeadlineError } from '../../services/NotionService/helpers/RemoteMediaDeadlineError';
import {
  MediaDownloadLimits,
  NOTION_FILE_DOWNLOAD_LIMITS,
} from '../../services/NotionService/helpers/mediaDownloadLimits';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySyncMappingsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncMappingsRepository';
import { AnkifySyncConflictsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncConflictsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifySyncLogsRepositoryInterface } from '../../data_layer/ankify/AnkifySyncLogsRepository';
import { syncLogStatus } from '../../lib/ankify/syncLogStatus';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { track } from '../../services/events/track';

import { NOTION_RECONNECT_NEEDED } from '../../lib/ankify/notionReconnectNeeded';

export type OnTokenInvalidFn = (owner: number) => Promise<void>;
import {
  AnkifyClient,
  AnkifyNotionSubscription,
  AnkifySyncMapping,
  NotionObjectType,
} from '../../entities/ankify';
import {
  AnkiConnectClient,
  AnkiConnectUnreachableError,
  AnkiNoteInfo,
} from '../../services/ankify/AnkiConnectClient';
import {
  ANKIFY_BASIC_MODEL,
  ankifyBasicCreateModelParams,
  ankifyClozeCreateModelParams,
} from '../../services/ankify/ankifyModels';
import { ensureAnkifyModels } from '../../services/ankify/ensureAnkifyModels';
import {
  AnkifyTemplateOverrides,
  AnkifyTemplateOverridesProvider,
  buildBasicModelFromTemplate,
} from '../../services/ankify/templateOverrides';
import {
  walkNotionPageForFlashcards,
  walkNotionDatabaseForFlashcards,
  NotionBlockChildrenFetcher,
  WalkNotionPageResult,
  WalkedNotionFlashcard,
  WalkedNotionMediaRef,
  SyncDiagnostic,
} from '../../services/ankify/notionPageWalker';
import {
  notionDatabasePagesFetcherFactory,
  NotionDatabasePagesFetcherFactory,
} from '../../services/ankify/notionDatabasePagesFetcher';
import { IUnsupportedNotionBlockRepository } from '../../data_layer/UnsupportedNotionBlockRepository';
import { NoActiveAnkifyClientError } from './SendUploadToRacUseCase';
import { NotionNotConnectedError } from './ExportReviewDataToNotionUseCase';
import { isNotionDatabaseNotPageError } from '../../services/NotionService/helpers/isNotionDatabaseNotPageError';
import { isNotionPageNotDatabaseError } from '../../services/NotionService/helpers/isNotionPageNotDatabaseError';
import { sanitizeDeckPath } from '../../lib/ankify/transforms/tags';
import { hashCardContent } from '../../lib/ankify/hashCardContent';
import {
  buildChildDeckName,
  buildDeckName,
} from '../../lib/ankify/transforms/deckName';
import type { AnkiWebSyncStatus } from '../../types/ankify/AnkiWebSyncStatus';

import { AnkifySyncSlots } from '../../lib/ankify/AnkifySyncSlots';
import {
  PageWalkRecord,
  shouldSkipPageWalk,
} from '../../lib/ankify/pageWalkSkip';
import { MAX_HELD_SESSION_LOCKS } from '../../data_layer/JobLockRepository';

export { NotionNotConnectedError } from './ExportReviewDataToNotionUseCase';

const SLOTS_RESERVED_FOR_BACKGROUND_SYNCS = 1;
const processAnkifySyncSlots = new AnkifySyncSlots(
  MAX_HELD_SESSION_LOCKS,
  SLOTS_RESERVED_FOR_BACKGROUND_SYNCS
);

export interface SyncNotionPageInput {
  owner: number;
  notionPageId: string;
  notionPageTitle?: string | null;
  notionPageUrl?: string | null;
  notionPageIcon?: string | null;
  targetDeck?: string | null;
  knownObjectType?: NotionObjectType | null;
  trigger: 'manual' | 'polling' | 'webhook';
  ankiConnectHost?: string;
}

export const ANKI_OFFLINE_SKIP_MESSAGE =
  'Anki client offline — will retry next tick';

export class AnkifyClientOfflineSkip {
  readonly skipped = true as const;
  readonly reason = 'client_offline' as const;
  constructor(public readonly subscriptionId: number | null) {}
}

export function isAnkifyClientOfflineSkip(
  value: SyncNotionPageOutcome
): value is AnkifyClientOfflineSkip {
  return value instanceof AnkifyClientOfflineSkip;
}

export class AnkifySyncAlreadyRunning {
  readonly skipped = true as const;
  readonly reason = 'sync_in_progress' as const;
  constructor(public readonly subscriptionId: number) {}
}

export function isAnkifySyncAlreadyRunning(
  value: SyncNotionPageOutcome
): value is AnkifySyncAlreadyRunning {
  return value instanceof AnkifySyncAlreadyRunning;
}

export class AnkifySyncAtCapacity {
  readonly skipped = true as const;
  readonly reason = 'sync_capacity' as const;
  constructor(public readonly subscriptionId: number) {}
}

export function isAnkifySyncAtCapacity(
  value: SyncNotionPageOutcome
): value is AnkifySyncAtCapacity {
  return value instanceof AnkifySyncAtCapacity;
}

export interface NotionPageMeta {
  title: string | null;
  url: string | null;
  icon: string | null;
  objectType?: NotionObjectType | null;
  lastEditedTime?: Date | null;
}

export type NotionPageMetaFetcher = (
  token: string
) => (
  notionPageId: string,
  knownObjectType?: NotionObjectType | null
) => Promise<NotionPageMeta>;

export type { AnkiWebSyncStatus };

export interface SyncNotionPageResult {
  client: AnkifyClient;
  subscription: AnkifyNotionSubscription;
  created: number;
  updated: number;
  conflicts: number;
  unchanged: number;
  errors: string[];
  errorCodes: AnkifySyncErrorCode[];
  ankiWebSync: AnkiWebSyncStatus;
  ankiWebSyncError: string | null;
  diagnostic: SyncDiagnostic | null;
}

export type AnkifySyncErrorCode =
  | 'card_failed'
  | 'media_failed'
  | 'media_budget_spent'
  | 'media_still_missing';

const recordCardError = (
  result: SyncNotionPageResult,
  code: AnkifySyncErrorCode,
  detail: string
): void => {
  result.errors.push(detail);
  result.errorCodes.push(code);
};

export type SyncNotionPageOutcome =
  | SyncNotionPageResult
  | AnkifyClientOfflineSkip
  | AnkifySyncAlreadyRunning
  | AnkifySyncAtCapacity;

interface ModTimePrefilter {
  mappingsByBlock: Map<string, AnkifySyncMapping>;
  skipBlockIds: Set<string>;
  infoByNoteId: Map<number, AnkiNoteInfo>;
}

export type AnkiConnectFactory = (
  host: string,
  port: number,
  apiKey: string | null
) => AnkiConnectClient;

export type NotionFetcherFactory = (
  token: string
) => NotionBlockChildrenFetcher;

const ANKI_CLIENT_FACTS_TTL_MS = 24 * 60 * 60 * 1000;

interface AnkiClientFacts {
  models: Set<string>;
  stylingAppliedAt: Map<string, number>;
  actions: { names: Set<string>; probedAt: number } | null;
}

const isFresh = (recordedAt: number | undefined): boolean =>
  recordedAt != null && Date.now() - recordedAt < ANKI_CLIENT_FACTS_TTL_MS;

interface DeckCreator {
  ensure(deckName: string): Promise<void>;
}

const deckCreatorFor = (ac: AnkiConnectClient): DeckCreator => {
  const created = new Set<string>();
  return {
    async ensure(deckName) {
      if (created.has(deckName)) {
        return;
      }
      await ac.createDeck(deckName);
      created.add(deckName);
    },
  };
};

interface ExistingMediaNames {
  load(): Promise<Set<string>>;
}

const loadedOnFirstUse = (
  loadNames: () => Promise<Set<string>>
): ExistingMediaNames => {
  let names: Promise<Set<string>> | null = null;
  return {
    load() {
      names ??= loadNames();
      return names;
    },
  };
};

type SyncWalk = 'full' | 'skipped';

const FRONT_FIELD_BASIC = 'Front';
const BACK_FIELD_BASIC = 'Back';
const ANKIFY_MEDIA_PATTERN = 'ankify-*';

export interface AnkifyMediaResponse {
  status: number;
  data: Buffer;
}

export type AnkifyMediaFetcher = (
  url: string,
  remainingBudgetMs: number
) => Promise<AnkifyMediaResponse>;

export const ANKIFY_MEDIA_IDLE_TIMEOUT_MS = 30_000;

export const ANKIFY_SYNC_MEDIA_BUDGET_MS = 3 * 60 * 1000;

const MEDIA_BUDGET_SPENT_MESSAGE =
  'skipped, this sync has used its media download time';

export const createGuardedMediaFetcher =
  (limits: MediaDownloadLimits): AnkifyMediaFetcher =>
  async (url, remainingBudgetMs) => {
    const data = await downloadMediaOrSkip(url, {
      ...limits,
      deadlineMs: Math.min(limits.deadlineMs, remainingBudgetMs),
    });
    if (data == null) {
      throw new Error('media file expired or missing (HTTP 403/404)');
    }
    return { status: 200, data };
  };

const guardedMediaFetcher = createGuardedMediaFetcher({
  ...NOTION_FILE_DOWNLOAD_LIMITS,
  idleTimeoutMs: ANKIFY_MEDIA_IDLE_TIMEOUT_MS,
});

interface MediaBudget {
  readonly endsAt: number;
}

export const MAX_PENDING_MEDIA_SYNCS = 3;

const MEDIA_PENDING_HASH_PATTERN = /^media-pending:(?:(\d{1,6}):)?([^:]+)$/;

interface StoredContentHash {
  renderHash: string | null;
  failedMediaSyncs: number;
}

const parseStoredContentHash = (
  contentHash: string | null
): StoredContentHash => {
  const match =
    contentHash == null ? null : MEDIA_PENDING_HASH_PATTERN.exec(contentHash);
  if (match == null) {
    return { renderHash: contentHash, failedMediaSyncs: 0 };
  }
  const failedMediaSyncs = match[1] == null ? 1 : Number(match[1]);
  return { renderHash: match[2], failedMediaSyncs };
};

const failedMediaSyncsAfter = (
  previousContentHash: string | null,
  renderHash: string,
  mediaPending: boolean
): number => {
  if (!mediaPending) {
    return 0;
  }
  const previous = parseStoredContentHash(previousContentHash);
  const earlierFailures =
    previous.renderHash === renderHash ? previous.failedMediaSyncs : 0;
  return Math.min(earlierFailures + 1, MAX_PENDING_MEDIA_SYNCS);
};

const hasGivenUpOnMedia = (
  contentHash: string | null,
  renderHash: string
): boolean => {
  const stored = parseStoredContentHash(contentHash);
  return (
    stored.renderHash === renderHash &&
    stored.failedMediaSyncs >= MAX_PENDING_MEDIA_SYNCS
  );
};

const storedContentHash = (renderHash: string, failedMediaSyncs: number) =>
  failedMediaSyncs > 0
    ? `media-pending:${failedMediaSyncs}:${renderHash}`
    : renderHash;

const renderHashOf = (contentHash: string | null) =>
  parseStoredContentHash(contentHash).renderHash;

const isTransientMediaFailure = (error: unknown) =>
  error instanceof RemoteMediaDeadlineError || isRemoteFetchTimeout(error);

type MediaUploadOutcome = 'stored' | 'failed' | 'retry_next_sync';

export type AnkifyZeroReasonCode =
  | 'empty_page'
  | 'no_matching_blocks'
  | 'all_blocks_unmatched';

const deriveReasonCode = (diagnostic: SyncDiagnostic): AnkifyZeroReasonCode => {
  if (diagnostic.blocks_scanned === 0) {
    return 'empty_page';
  }
  if (
    diagnostic.pattern_hits == null ||
    Object.keys(diagnostic.pattern_hits).length === 0
  ) {
    return 'all_blocks_unmatched';
  }
  return 'no_matching_blocks';
};

const summarizeCardErrors = (errors: string[]): string | null => {
  if (errors.length === 0) {
    return null;
  }
  const noun = errors.length === 1 ? 'card' : 'cards';
  return `${errors.length} ${noun} failed: ${errors[0]}`;
};

function isNotionNotFoundError(error: unknown): boolean {
  return (
    error != null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code: unknown }).code === 'object_not_found'
  );
}

function isNotionUnauthorizedError(error: unknown): boolean {
  return (
    error != null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code: unknown }).code === 'unauthorized'
  );
}

export class SyncNotionPageToRacUseCase {
  private readonly factsByClient = new Map<number, AnkiClientFacts>();

  private readonly pageWalksBySubscription = new Map<number, PageWalkRecord>();

  constructor(
    private readonly clients: AnkifyClientsRepositoryInterface,
    private readonly mappings: AnkifySyncMappingsRepositoryInterface,
    private readonly conflicts: AnkifySyncConflictsRepositoryInterface,
    private readonly subscriptions: AnkifyNotionSubscriptionsRepositoryInterface,
    private readonly logs: AnkifySyncLogsRepositoryInterface,
    private readonly notionRepo: INotionRepository,
    private readonly ankiConnect: AnkiConnectFactory,
    private readonly notionFetcher: NotionFetcherFactory,
    private readonly notionPageMeta?: NotionPageMetaFetcher,
    private readonly mediaFetcher: AnkifyMediaFetcher = guardedMediaFetcher,
    private readonly onTokenInvalid?: OnTokenInvalidFn,
    private readonly templateOverridesProvider?: AnkifyTemplateOverridesProvider,
    private readonly databasePagesFetcher: NotionDatabasePagesFetcherFactory = notionDatabasePagesFetcherFactory,
    private readonly unsupportedBlockRepo?: IUnsupportedNotionBlockRepository,
    private readonly syncSlots: AnkifySyncSlots = processAnkifySyncSlots
  ) {}

  private clientFacts(clientId: number): AnkiClientFacts {
    let facts = this.factsByClient.get(clientId);
    if (facts == null) {
      facts = { models: new Set(), stylingAppliedAt: new Map(), actions: null };
      this.factsByClient.set(clientId, facts);
    }
    return facts;
  }

  async execute(input: SyncNotionPageInput): Promise<SyncNotionPageOutcome> {
    const client = await this.clients.findActiveByOwner(input.owner);
    if (client == null) {
      if (input.trigger === 'polling') {
        return this.skipOfflinePoll(input);
      }
      throw new NoActiveAnkifyClientError();
    }
    await this.clients.touchLastActiveAt(client.id);

    const ac = this.buildAnkiConnect(input, client);

    if (
      input.trigger === 'polling' &&
      !(await this.isAnkiConnectReachable(ac))
    ) {
      return this.skipOfflinePoll(input);
    }

    const token = await this.notionRepo.getNotionToken(String(input.owner));
    if (token == null || token.trim().length === 0) {
      throw new NotionNotConnectedError();
    }

    const {
      pageTitle,
      pageUrl,
      pageIcon,
      resolvedObjectType,
      pageLastEditedAt,
    } = await this.resolvePageMeta(token, input);

    const subscription = await this.subscriptions.upsert({
      owner: input.owner,
      ankify_client_id: client.id,
      notion_page_id: input.notionPageId,
      notion_page_title: pageTitle,
      notion_page_url: pageUrl,
      notion_page_icon: pageIcon,
      target_deck: input.targetDeck,
      enabled: true,
    });

    if (resolvedObjectType != null) {
      await this.rememberObjectType(subscription, resolvedObjectType);
    }

    const slot = this.syncSlots.tryTake({
      owner: input.owner,
      background: input.trigger !== 'manual',
    });
    if (!slot.taken) {
      return this.skipWithoutSlot(input, subscription.id, slot.reason);
    }
    const run = await this.subscriptions
      .runSyncExclusively(subscription.id, () =>
        this.syncHoldingLock({
          input,
          token,
          client,
          subscription,
          ac,
          pageLastEditedAt,
        })
      )
      .finally(slot.release);
    if (run.acquired) {
      return run.value;
    }
    if (run.reason === 'at_capacity') {
      console.warn(
        `[ankify-sync] too many syncs running in this process; skipped ${input.trigger} sync of subscription ${subscription.id}`
      );
      return new AnkifySyncAtCapacity(subscription.id);
    }
    console.info(
      `[ankify-sync] subscription ${subscription.id} is already syncing; skipped ${input.trigger} sync`
    );
    return new AnkifySyncAlreadyRunning(subscription.id);
  }

  private skipWithoutSlot(
    input: SyncNotionPageInput,
    subscriptionId: number,
    reason: 'owner_busy' | 'at_capacity'
  ): AnkifySyncAlreadyRunning | AnkifySyncAtCapacity {
    if (reason === 'owner_busy') {
      console.info(
        `[ankify-sync] owner of subscription ${subscriptionId} has another sync running; skipped ${input.trigger} sync`
      );
      return new AnkifySyncAlreadyRunning(subscriptionId);
    }
    console.warn(
      `[ankify-sync] too many syncs running in this process; skipped ${input.trigger} sync of subscription ${subscriptionId}`
    );
    return new AnkifySyncAtCapacity(subscriptionId);
  }

  private async syncHoldingLock(args: {
    input: SyncNotionPageInput;
    token: string;
    client: AnkifyClient;
    subscription: AnkifyNotionSubscription;
    ac: AnkiConnectClient;
    pageLastEditedAt: Date | null;
  }): Promise<SyncNotionPageResult> {
    const { input, token, client, subscription, ac } = args;
    const result: SyncNotionPageResult = {
      client,
      subscription,
      created: 0,
      updated: 0,
      conflicts: 0,
      unchanged: 0,
      errors: [],
      errorCodes: [],
      ankiWebSync: 'skipped',
      ankiWebSyncError: null,
      diagnostic: null,
    };

    const fingerprint = await this.pageWalkFingerprint(
      input,
      client,
      subscription
    );
    if (
      fingerprint != null &&
      shouldSkipPageWalk({
        trigger: input.trigger,
        objectType: subscription.notion_object_type,
        pageLastEditedAt: args.pageLastEditedAt,
        lastError: subscription.last_error,
        fingerprint,
        lastWalk: this.pageWalksBySubscription.get(subscription.id) ?? null,
        now: Date.now(),
      })
    ) {
      await this.subscriptions.recordPoll(subscription.id, {
        synced: true,
        error: null,
      });
      await this.persistSyncLog(input, client, result, 'skipped');
      return result;
    }

    const walkStartedAt = Date.now();
    try {
      const { readsOtherPages } = await this.runSync({
        input,
        token,
        client,
        subscription,
        result,
        ac,
      });
      await this.subscriptions.recordPoll(subscription.id, {
        synced: true,
        error: summarizeCardErrors(result.errors),
      });
      this.rememberWalk({
        subscription,
        client,
        result,
        fingerprint,
        startedAt: walkStartedAt,
        readsOtherPages,
      });
    } catch (error) {
      this.pageWalksBySubscription.delete(subscription.id);
      this.factsByClient.delete(client.id);
      const message = (error as Error).message;
      result.errors.push(message);
      await this.subscriptions.recordPoll(subscription.id, {
        error: message,
      });
      if (isNotionNotFoundError(error)) {
        await this.subscriptions.setEnabled(subscription.id, false);
      }
      if (isNotionUnauthorizedError(error)) {
        if (this.onTokenInvalid != null) {
          await this.onTokenInvalid(input.owner);
        } else {
          await this.notionRepo.markTokenInvalid(input.owner);
        }
        await this.subscriptions.setEnabled(subscription.id, false);
        await this.subscriptions.recordPoll(subscription.id, {
          error: NOTION_RECONNECT_NEEDED,
        });
      }
      throw error;
    } finally {
      await this.persistSyncLog(input, client, result, 'full');
    }

    return result;
  }

  private async pageWalkFingerprint(
    input: SyncNotionPageInput,
    client: AnkifyClient,
    subscription: AnkifyNotionSubscription
  ): Promise<string | null> {
    if (input.trigger !== 'polling') {
      return null;
    }
    const rootOverrides =
      (await this.templateOverridesProvider?.(
        input.owner,
        input.notionPageId
      )) ?? null;
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          client.id,
          buildDeckName(
            subscription.target_deck,
            subscription.notion_page_title
          ),
          rootOverrides,
        ])
      )
      .digest('hex');
  }

  private rememberWalk(args: {
    subscription: AnkifyNotionSubscription;
    client: AnkifyClient;
    result: SyncNotionPageResult;
    fingerprint: string | null;
    startedAt: number;
    readsOtherPages: boolean;
  }): void {
    const { subscription, result, fingerprint } = args;
    const clean = result.errors.length === 0 && result.conflicts === 0;
    if (!clean) {
      this.factsByClient.delete(args.client.id);
    }
    if (clean && fingerprint != null) {
      this.pageWalksBySubscription.set(subscription.id, {
        startedAt: args.startedAt,
        fingerprint,
        readsOtherPages: args.readsOtherPages,
      });
      return;
    }
    this.pageWalksBySubscription.delete(subscription.id);
  }

  private buildAnkiConnect(
    input: SyncNotionPageInput,
    client: AnkifyClient
  ): AnkiConnectClient {
    return this.ankiConnect(
      input.ankiConnectHost ?? 'localhost',
      client.anki_port,
      client.anki_connect_api_key
    );
  }

  private async isAnkiConnectReachable(
    ac: AnkiConnectClient
  ): Promise<boolean> {
    try {
      await ac.ping();
      return true;
    } catch (error) {
      if (error instanceof AnkiConnectUnreachableError) {
        return false;
      }
      throw error;
    }
  }

  private async skipOfflinePoll(
    input: SyncNotionPageInput
  ): Promise<AnkifyClientOfflineSkip> {
    const existing = await this.subscriptions.findByOwnerAndPageId(
      input.owner,
      input.notionPageId
    );
    if (existing != null) {
      await this.subscriptions.recordPoll(existing.id, {
        error: ANKI_OFFLINE_SKIP_MESSAGE,
      });
    }
    console.info(
      `[ankify-polling] Anki client offline for owner ${input.owner}; skipped Notion fetch`
    );
    return new AnkifyClientOfflineSkip(existing?.id ?? null);
  }

  private async resolvePageMeta(
    token: string,
    input: SyncNotionPageInput
  ): Promise<{
    pageTitle: string | null | undefined;
    pageUrl: string | null | undefined;
    pageIcon: string | null | undefined;
    resolvedObjectType: NotionObjectType | null;
    pageLastEditedAt: Date | null;
  }> {
    let pageTitle: string | null | undefined = input.notionPageTitle;
    let pageUrl: string | null | undefined = input.notionPageUrl;
    let pageIcon: string | null | undefined = input.notionPageIcon;
    if (this.notionPageMeta == null) {
      return {
        pageTitle,
        pageUrl,
        pageIcon,
        resolvedObjectType: null,
        pageLastEditedAt: null,
      };
    }
    try {
      const meta = await this.notionPageMeta(token)(
        input.notionPageId,
        input.knownObjectType ?? null
      );
      pageTitle = meta.title;
      pageUrl = meta.url;
      pageIcon = meta.icon;
      return {
        pageTitle,
        pageUrl,
        pageIcon,
        resolvedObjectType: meta.objectType ?? null,
        pageLastEditedAt: meta.lastEditedTime ?? null,
      };
    } catch {
      return {
        pageTitle,
        pageUrl,
        pageIcon,
        resolvedObjectType: null,
        pageLastEditedAt: null,
      };
    }
  }

  private emitZeroCardsEvent(
    input: SyncNotionPageInput,
    diagnostic: SyncDiagnostic
  ): void {
    const reasonCode = deriveReasonCode(diagnostic);
    const pageIdHash = crypto
      .createHash('sha256')
      .update(input.notionPageId)
      .digest('hex');
    track('ankify_zero_cards', {
      userId: input.owner,
      props: {
        source_type: 'notion_page',
        file_hash: pageIdHash,
        parser_path: 'ankify/notionPageWalker',
        reason_code: reasonCode,
        blocks_scanned: diagnostic.blocks_scanned,
        blocks_matched: diagnostic.blocks_matched,
        trigger: input.trigger,
      },
    });
  }

  private async runSync(args: {
    input: SyncNotionPageInput;
    token: string;
    client: AnkifyClient;
    subscription: AnkifyNotionSubscription;
    result: SyncNotionPageResult;
    ac: AnkiConnectClient;
  }): Promise<{ readsOtherPages: boolean }> {
    const { input, token, client, subscription, result, ac } = args;
    const fetchChildren = this.notionFetcher(token);
    const walkResult = await this.walkSource(
      input.notionPageId,
      token,
      fetchChildren,
      subscription
    );
    const { cards, diagnostic } = walkResult;
    result.diagnostic = diagnostic;
    this.recordUnsupportedBlocks(walkResult.unsupportedTypes ?? []);

    if (cards.length === 0) {
      this.emitZeroCardsEvent(input, diagnostic);
    }

    const parentDeckName = buildDeckName(
      subscription.target_deck,
      subscription.notion_page_title
    );
    const decks = deckCreatorFor(ac);
    if (subscription.last_synced_at == null) {
      await decks.ensure(parentDeckName);
    }

    const overridesByPage = await this.resolveCardOverrides(
      input.owner,
      input.notionPageId,
      cards
    );
    await this.ensureModelsForOverrides(ac, client, overridesByPage);

    const existingMediaNames = loadedOnFirstUse(() =>
      this.loadExistingMediaNames(ac)
    );
    const prefilter = await this.buildModTimePrefilter(ac, client, cards);
    const pendingConflicts = await this.loadPendingConflicts(client, prefilter);
    const placedBlockIds = new Set<string>();
    const mediaBudget: MediaBudget = {
      endsAt: Date.now() + ANKIFY_SYNC_MEDIA_BUDGET_MS,
    };

    for (const card of cards) {
      await this.processCard({
        card,
        client,
        subscription,
        ac,
        input,
        result,
        existingMediaNames,
        mediaBudget,
        deckName: this.cardDeckName(parentDeckName, card),
        overrides: this.overridesForCard(
          overridesByPage,
          card,
          input.notionPageId
        ),
        existing: prefilter.mappingsByBlock.get(card.notion_block_id) ?? null,
        unchangedByModTime: prefilter.skipBlockIds.has(card.notion_block_id),
        prefetchedInfo: prefilter.infoByNoteId,
        pendingConflicts,
        decks,
        placedBlockIds,
      });
    }

    await this.consolidateMappedNotes({
      cards,
      client,
      subscription,
      ac,
      input,
      result,
      parentDeckName,
      mappingsByBlock: prefilter.mappingsByBlock,
      placedBlockIds,
      decks,
    });

    await this.runFinalAnkiWebSync(ac, result);
    return { readsOtherPages: walkResult.readsOtherPages };
  }

  private async loadPendingConflicts(
    client: AnkifyClient,
    prefilter: ModTimePrefilter
  ): Promise<Set<string>> {
    const changedBlockIds = [...prefilter.mappingsByBlock.keys()].filter(
      (blockId) => !prefilter.skipBlockIds.has(blockId)
    );
    if (changedBlockIds.length === 0) {
      return new Set();
    }
    return this.conflicts.pendingSourceIds(client.id, changedBlockIds);
  }

  private async probeAnkiConnectActions(
    ac: AnkiConnectClient,
    client: AnkifyClient
  ): Promise<Set<string>> {
    const facts = this.clientFacts(client.id);
    if (facts.actions != null && isFresh(facts.actions.probedAt)) {
      return facts.actions.names;
    }
    try {
      const names = new Set(await ac.apiReflect());
      if (names.size > 0) {
        facts.actions = { names, probedAt: Date.now() };
      }
      return names;
    } catch {
      return new Set<string>();
    }
  }

  private async buildModTimePrefilter(
    ac: AnkiConnectClient,
    client: AnkifyClient,
    cards: WalkedNotionFlashcard[]
  ): Promise<ModTimePrefilter> {
    const mappingsByBlock = await this.loadExistingMappings(client, cards);
    const skipBlockIds = new Set<string>();
    const infoByNoteId = new Map<number, AnkiNoteInfo>();
    if (mappingsByBlock.size === 0) {
      return { mappingsByBlock, skipBlockIds, infoByNoteId };
    }

    const actions = await this.probeAnkiConnectActions(ac, client);
    if (!actions.has('notesModTime')) {
      return { mappingsByBlock, skipBlockIds, infoByNoteId };
    }

    const noteIds = [...mappingsByBlock.values()].map((m) => m.anki_note_id);
    const modTimes = await ac.notesModTime(noteIds);
    const modByNoteId = new Map(modTimes.map((m) => [m.noteId, m.mod]));
    const cardByBlock = new Map(cards.map((c) => [c.notion_block_id, c]));

    const changedNoteIds: number[] = [];
    for (const [blockId, mapping] of mappingsByBlock) {
      const card = cardByBlock.get(blockId);
      if (card == null) {
        continue;
      }
      if (this.isUnchangedSinceLastSync(card, mapping, modByNoteId)) {
        skipBlockIds.add(blockId);
      } else {
        changedNoteIds.push(mapping.anki_note_id);
      }
    }

    if (changedNoteIds.length > 0) {
      const infos = await ac.notesInfo(changedNoteIds);
      for (const info of infos) {
        if (info?.noteId != null) {
          infoByNoteId.set(info.noteId, info);
        }
      }
    }
    return { mappingsByBlock, skipBlockIds, infoByNoteId };
  }

  private async loadExistingMappings(
    client: AnkifyClient,
    cards: WalkedNotionFlashcard[]
  ): Promise<Map<string, AnkifySyncMapping>> {
    const found = await this.mappings.findBySourceIds(
      client.id,
      cards.map((card) => card.notion_block_id)
    );
    return new Map(found.map((mapping) => [mapping.source_id, mapping]));
  }

  private isUnchangedSinceLastSync(
    card: WalkedNotionFlashcard,
    mapping: AnkifySyncMapping,
    modByNoteId: Map<number, number>
  ): boolean {
    const ankiMod = modByNoteId.get(mapping.anki_note_id);
    if (ankiMod == null) {
      return false;
    }
    const lastSyncedSeconds = Math.floor(
      mapping.last_synced_at.getTime() / 1000
    );
    const notionUnchanged =
      card.notion_last_edited_at.getTime() <= mapping.last_synced_at.getTime();
    const ankiUnchanged = ankiMod <= lastSyncedSeconds;
    const renderHash = hashCardContent(card.front, card.back);
    const renderUnchanged =
      mapping.content_hash === renderHash ||
      hasGivenUpOnMedia(mapping.content_hash, renderHash);
    return notionUnchanged && ankiUnchanged && renderUnchanged;
  }

  private cardDeckName(
    parentDeckName: string,
    card: WalkedNotionFlashcard
  ): string {
    if (card.notion_page_id == null) {
      return parentDeckName;
    }
    return buildChildDeckName(parentDeckName, card.notion_page_title);
  }

  private overridesForCard(
    overridesByPage: Map<string, AnkifyTemplateOverrides | null>,
    card: WalkedNotionFlashcard,
    rootPageId: string
  ): AnkifyTemplateOverrides | null {
    return overridesByPage.get(card.notion_page_id ?? rootPageId) ?? null;
  }

  private async resolveCardOverrides(
    owner: number,
    rootPageId: string,
    cards: WalkedNotionFlashcard[]
  ): Promise<Map<string, AnkifyTemplateOverrides | null>> {
    const overridesByPage = new Map<string, AnkifyTemplateOverrides | null>();
    overridesByPage.set(
      rootPageId,
      (await this.templateOverridesProvider?.(owner, rootPageId)) ?? null
    );
    for (const card of cards) {
      const pageId = card.notion_page_id;
      if (pageId == null || overridesByPage.has(pageId)) {
        continue;
      }
      overridesByPage.set(
        pageId,
        (await this.templateOverridesProvider?.(owner, pageId, rootPageId)) ??
          null
      );
    }
    return overridesByPage;
  }

  private async ensureModelsForOverrides(
    ac: AnkiConnectClient,
    client: AnkifyClient,
    overridesByPage: Map<string, AnkifyTemplateOverrides | null>
  ): Promise<void> {
    const seenModels = new Set<string>();
    for (const overrides of overridesByPage.values()) {
      const modelName = overrides?.basicModelName ?? ANKIFY_BASIC_MODEL;
      if (seenModels.has(modelName)) {
        continue;
      }
      seenModels.add(modelName);
      await ensureAnkifyModels(
        ac,
        this.clientFacts(client.id).models,
        overrides
      );
      await this.refreshAnkifyModelStyling(ac, client, overrides);
    }
  }

  private findMisplacedMappingsByDeck(args: {
    cards: WalkedNotionFlashcard[];
    parentDeckName: string;
    targetDeckSet: boolean;
    mappingsByBlock: Map<string, AnkifySyncMapping>;
    placedBlockIds: Set<string>;
  }): Map<string, AnkifySyncMapping[]> {
    const { cards, parentDeckName, targetDeckSet } = args;
    const misplacedByDeck = new Map<string, AnkifySyncMapping[]>();
    for (const card of cards) {
      if (
        (card.notion_page_id == null && !targetDeckSet) ||
        args.placedBlockIds.has(card.notion_block_id)
      ) {
        continue;
      }
      const expectedDeck = this.cardDeckName(parentDeckName, card);
      const mapping = args.mappingsByBlock.get(card.notion_block_id);
      if (mapping == null || mapping.deck_name === expectedDeck) {
        continue;
      }
      const group = misplacedByDeck.get(expectedDeck) ?? [];
      group.push(mapping);
      misplacedByDeck.set(expectedDeck, group);
    }
    return misplacedByDeck;
  }

  private async consolidateMappedNotes(args: {
    cards: WalkedNotionFlashcard[];
    client: AnkifyClient;
    subscription: AnkifyNotionSubscription;
    ac: AnkiConnectClient;
    input: SyncNotionPageInput;
    result: SyncNotionPageResult;
    parentDeckName: string;
    mappingsByBlock: Map<string, AnkifySyncMapping>;
    placedBlockIds: Set<string>;
    decks: DeckCreator;
  }): Promise<void> {
    const { cards, client, subscription, ac, input, result, parentDeckName } =
      args;
    const targetDeckSet = sanitizeDeckPath(subscription.target_deck).length > 0;

    const misplacedByDeck = this.findMisplacedMappingsByDeck({
      cards,
      parentDeckName,
      targetDeckSet,
      mappingsByBlock: args.mappingsByBlock,
      placedBlockIds: args.placedBlockIds,
    });

    for (const [deckName, misplaced] of misplacedByDeck) {
      const noteIds = misplaced.map((m) => m.anki_note_id);
      const info = await ac.notesInfo(noteIds);
      const cardIds = info.flatMap((note) => note.cards ?? []);
      if (cardIds.length > 0) {
        await args.decks.ensure(deckName);
        await ac.changeDeck(cardIds, deckName);
      }

      for (const mapping of misplaced) {
        await this.mappings.upsert({
          ankify_client_id: client.id,
          source_id: mapping.source_id,
          source_type: mapping.source_type,
          anki_note_id: mapping.anki_note_id,
          deck_name: deckName,
        });
      }

      this.emitFollowedDeckEvent(input, deckName, misplaced.length);
      result.updated += misplaced.length;
    }
  }

  private emitFollowedDeckEvent(
    input: SyncNotionPageInput,
    deckName: string,
    movedNotes: number
  ): void {
    const pageIdHash = crypto
      .createHash('sha256')
      .update(input.notionPageId)
      .digest('hex');
    const deckHash = crypto.createHash('sha256').update(deckName).digest('hex');
    track('ankify_sync_followed_deck', {
      userId: input.owner,
      props: {
        source_type: 'notion_page',
        file_hash: pageIdHash,
        deck_hash: deckHash,
        moved_notes: movedNotes,
        trigger: input.trigger,
      },
    });
  }

  private async walkSource(
    notionId: string,
    token: string,
    fetchChildren: NotionBlockChildrenFetcher,
    subscription: AnkifyNotionSubscription
  ): Promise<WalkNotionPageResult> {
    if (subscription.notion_object_type === 'database') {
      return walkNotionDatabaseForFlashcards(
        notionId,
        fetchChildren,
        this.databasePagesFetcher(token)
      );
    }
    let pageResult: WalkNotionPageResult;
    try {
      pageResult = await walkNotionPageForFlashcards(notionId, fetchChildren);
    } catch (error) {
      if (isNotionDatabaseNotPageError(error)) {
        await this.rememberObjectType(subscription, 'database');
        return walkNotionDatabaseForFlashcards(
          notionId,
          fetchChildren,
          this.databasePagesFetcher(token)
        );
      }
      throw error;
    }
    if (pageResult.cards.length > 0) {
      await this.rememberObjectType(subscription, 'page');
      return pageResult;
    }
    if (subscription.notion_object_type === 'page') {
      return pageResult;
    }
    return this.walkDatabaseOrFallback(
      notionId,
      token,
      fetchChildren,
      pageResult,
      subscription
    );
  }

  private async rememberObjectType(
    subscription: AnkifyNotionSubscription,
    objectType: NotionObjectType
  ): Promise<void> {
    if (subscription.notion_object_type === objectType) {
      return;
    }
    subscription.notion_object_type = objectType;
    await this.subscriptions.recordObjectType(subscription.id, objectType);
  }

  private async walkDatabaseOrFallback(
    notionId: string,
    token: string,
    fetchChildren: NotionBlockChildrenFetcher,
    pageResult: WalkNotionPageResult,
    subscription: AnkifyNotionSubscription
  ): Promise<WalkNotionPageResult> {
    try {
      const databaseResult = await walkNotionDatabaseForFlashcards(
        notionId,
        fetchChildren,
        this.databasePagesFetcher(token)
      );
      if (databaseResult.cards.length > 0) {
        return databaseResult;
      }
      return pageResult;
    } catch (error) {
      if (isNotionPageNotDatabaseError(error)) {
        await this.rememberObjectType(subscription, 'page');
      }
      return pageResult;
    }
  }

  private async loadExistingMediaNames(
    ac: AnkiConnectClient
  ): Promise<Set<string>> {
    try {
      const names = await ac.getMediaFilesNames(ANKIFY_MEDIA_PATTERN);
      return new Set(names);
    } catch {
      return new Set<string>();
    }
  }

  private async uploadCardMedia(
    ac: AnkiConnectClient,
    card: WalkedNotionFlashcard,
    result: SyncNotionPageResult,
    existingMediaNames: ExistingMediaNames,
    mediaBudget: MediaBudget
  ): Promise<boolean> {
    let mediaPending = false;
    for (const ref of card.media) {
      if (ref.filename == null) {
        continue;
      }
      const knownNames = await existingMediaNames.load();
      if (knownNames.has(ref.filename)) {
        continue;
      }
      const outcome = await this.uploadSingleMediaRef(
        ac,
        ref,
        ref.filename,
        result,
        mediaBudget
      );
      if (outcome === 'retry_next_sync') {
        mediaPending = true;
      } else {
        knownNames.add(ref.filename);
      }
    }
    return mediaPending;
  }

  private async uploadSingleMediaRef(
    ac: AnkiConnectClient,
    ref: WalkedNotionMediaRef,
    filename: string,
    result: SyncNotionPageResult,
    mediaBudget: MediaBudget
  ): Promise<MediaUploadOutcome> {
    const remainingBudgetMs = mediaBudget.endsAt - Date.now();
    if (remainingBudgetMs <= 0) {
      recordCardError(
        result,
        'media_budget_spent',
        `${ref.kind} ${ref.block_id}: ${MEDIA_BUDGET_SPENT_MESSAGE}`
      );
      return 'retry_next_sync';
    }
    try {
      const response = await this.mediaFetcher(ref.url, remainingBudgetMs);
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`HTTP ${response.status}`);
      }
      await ac.storeMediaFile({
        filename,
        data: response.data.toString('base64'),
      });
      return 'stored';
    } catch (error) {
      const budgetSpent =
        Date.now() >= mediaBudget.endsAt &&
        error instanceof RemoteMediaDeadlineError;
      const message = budgetSpent
        ? MEDIA_BUDGET_SPENT_MESSAGE
        : (error as Error).message;
      recordCardError(
        result,
        budgetSpent ? 'media_budget_spent' : 'media_failed',
        `${ref.kind} ${ref.block_id}: ${message}`
      );
      return isTransientMediaFailure(error) ? 'retry_next_sync' : 'failed';
    }
  }

  private async refreshAnkifyModelStyling(
    ac: AnkiConnectClient,
    client: AnkifyClient,
    overrides: AnkifyTemplateOverrides | null
  ): Promise<void> {
    const basic = overrides
      ? buildBasicModelFromTemplate(
          overrides.basicTemplate,
          overrides.basicModelName
        )
      : ankifyBasicCreateModelParams();
    const cloze = ankifyClozeCreateModelParams();
    const stylings = [basic, cloze].map((model) => ({
      name: model.modelName,
      css: model.css,
    }));
    const templates = [basic, cloze].map((model) => ({
      name: model.modelName,
      templates: Object.fromEntries(
        model.cardTemplates.map((t) => [
          t.Name,
          { Front: t.Front, Back: t.Back },
        ])
      ),
    }));
    const stylingHash = crypto
      .createHash('sha256')
      .update(JSON.stringify([stylings, templates]))
      .digest('hex');
    const facts = this.clientFacts(client.id);
    if (isFresh(facts.stylingAppliedAt.get(stylingHash))) {
      return;
    }
    for (const styling of stylings) {
      await ac.updateModelStyling(styling);
    }
    for (const template of templates) {
      await ac.updateModelTemplates(template);
    }
    facts.stylingAppliedAt.set(stylingHash, Date.now());
  }

  private buildBasicNote(args: {
    deckName: string;
    front: string;
    back: string;
    overrides: AnkifyTemplateOverrides | null;
  }) {
    const modelName = args.overrides?.basicModelName ?? ANKIFY_BASIC_MODEL;
    const fields: Record<string, string> = {
      [FRONT_FIELD_BASIC]: args.front,
      [BACK_FIELD_BASIC]: args.back,
    };
    if (args.overrides) {
      fields.MyMedia = '';
    }
    return {
      deckName: args.deckName,
      modelName,
      fields,
      tags: ['ankify-notion-sync'],
      options: { allowDuplicate: true },
    };
  }

  private async processCard(args: {
    card: WalkedNotionFlashcard;
    client: AnkifyClient;
    subscription: AnkifyNotionSubscription;
    ac: AnkiConnectClient;
    input: SyncNotionPageInput;
    result: SyncNotionPageResult;
    existingMediaNames: ExistingMediaNames;
    mediaBudget: MediaBudget;
    deckName: string;
    overrides: AnkifyTemplateOverrides | null;
    existing: AnkifySyncMapping | null;
    unchangedByModTime: boolean;
    prefetchedInfo: Map<number, AnkiNoteInfo>;
    pendingConflicts: Set<string>;
    decks: DeckCreator;
    placedBlockIds: Set<string>;
  }): Promise<void> {
    const {
      card,
      client,
      subscription,
      ac,
      input,
      result,
      existingMediaNames,
      mediaBudget,
      deckName,
      overrides,
      existing,
      unchangedByModTime,
      prefetchedInfo,
    } = args;
    if (existing != null && unchangedByModTime) {
      result.unchanged += 1;
      return;
    }
    try {
      if (existing != null && args.pendingConflicts.has(card.notion_block_id)) {
        result.conflicts += 1;
        return;
      }
      const renderHash = hashCardContent(card.front, card.back);
      const previousContentHash = existing?.content_hash ?? null;
      const contentHash = hasGivenUpOnMedia(previousContentHash, renderHash)
        ? storedContentHash(renderHash, MAX_PENDING_MEDIA_SYNCS)
        : await this.contentHashAfterMediaUpload({
            ac,
            card,
            result,
            existingMediaNames,
            mediaBudget,
            previousContentHash,
            renderHash,
          });
      if (existing == null) {
        await args.decks.ensure(deckName);
        const ankiNoteId = await ac.addNote(
          this.buildBasicNote({
            deckName,
            front: card.front,
            back: card.back,
            overrides,
          })
        );
        await this.mappings.upsert({
          ankify_client_id: client.id,
          source_id: card.notion_block_id,
          source_type: 'notion_block',
          anki_note_id: ankiNoteId,
          deck_name: deckName,
          content_hash: contentHash,
        });
        args.placedBlockIds.add(card.notion_block_id);
        result.created += 1;
        return;
      }

      await this.reconcileExistingCard({
        card,
        existing,
        client,
        subscription,
        ac,
        input,
        result,
        deckName,
        overrides,
        prefetchedInfo,
        renderHash,
        contentHash,
        decks: args.decks,
        placedBlockIds: args.placedBlockIds,
      });
    } catch (error) {
      recordCardError(
        result,
        'card_failed',
        `Block ${card.notion_block_id}: ${(error as Error).message}`
      );
    }
  }

  private async contentHashAfterMediaUpload(args: {
    ac: AnkiConnectClient;
    card: WalkedNotionFlashcard;
    result: SyncNotionPageResult;
    existingMediaNames: ExistingMediaNames;
    mediaBudget: MediaBudget;
    previousContentHash: string | null;
    renderHash: string;
  }): Promise<string> {
    const { card, result, renderHash } = args;
    const mediaPending = await this.uploadCardMedia(
      args.ac,
      card,
      result,
      args.existingMediaNames,
      args.mediaBudget
    );
    const failedMediaSyncs = failedMediaSyncsAfter(
      args.previousContentHash,
      renderHash,
      mediaPending
    );
    if (failedMediaSyncs >= MAX_PENDING_MEDIA_SYNCS) {
      recordCardError(
        result,
        'media_still_missing',
        `Block ${card.notion_block_id}: media still missing after ${failedMediaSyncs} syncs; it is fetched again only when the card's text changes in Notion`
      );
    }
    return storedContentHash(renderHash, failedMediaSyncs);
  }

  private async reconcileExistingCard(args: {
    card: WalkedNotionFlashcard;
    existing: AnkifySyncMapping;
    client: AnkifyClient;
    subscription: AnkifyNotionSubscription;
    ac: AnkiConnectClient;
    input: SyncNotionPageInput;
    result: SyncNotionPageResult;
    deckName: string;
    overrides: AnkifyTemplateOverrides | null;
    prefetchedInfo: Map<number, AnkiNoteInfo>;
    renderHash: string;
    contentHash: string;
    decks: DeckCreator;
    placedBlockIds: Set<string>;
  }): Promise<void> {
    const {
      card,
      existing,
      client,
      ac,
      result,
      deckName,
      overrides,
      renderHash,
      contentHash,
    } = args;
    const lastSyncedAt = existing.last_synced_at;
    const ankiNote =
      args.prefetchedInfo.get(existing.anki_note_id) ??
      (await ac.notesInfo([existing.anki_note_id]))[0];

    if (ankiNote?.noteId == null) {
      await this.mappings.deleteByAnkiNoteId(client.id, existing.anki_note_id);
      await args.decks.ensure(deckName);
      const ankiNoteId = await ac.addNote(
        this.buildBasicNote({
          deckName,
          front: card.front,
          back: card.back,
          overrides,
        })
      );
      await this.mappings.upsert({
        ankify_client_id: client.id,
        source_id: card.notion_block_id,
        source_type: existing.source_type,
        anki_note_id: ankiNoteId,
        deck_name: deckName,
        content_hash: contentHash,
      });
      args.placedBlockIds.add(card.notion_block_id);
      result.created += 1;
      return;
    }

    const ankiMod = ankiNote.mod ?? null;
    const ankiFront = ankiNote.fields?.[FRONT_FIELD_BASIC]?.value ?? '';
    const ankiBack = ankiNote.fields?.[BACK_FIELD_BASIC]?.value ?? '';
    const lastSyncedSeconds = Math.floor(lastSyncedAt.getTime() / 1000);
    const { subscription, input } = args;

    const notionChanged =
      card.notion_last_edited_at.getTime() > lastSyncedAt.getTime();
    const renderChanged = renderHashOf(existing.content_hash) !== renderHash;
    const ankiChanged = ankiMod != null && ankiMod > lastSyncedSeconds;
    const ankiContentDiffers =
      ankiFront !== card.front || ankiBack !== card.back;

    if (notionChanged && ankiChanged && ankiContentDiffers) {
      await this.conflicts.recordOrFindPending({
        owner: input.owner,
        ankify_client_id: client.id,
        subscription_id: subscription.id,
        source_id: card.notion_block_id,
        anki_note_id: existing.anki_note_id,
        kind: 'both_edited',
        notion_last_edited_at: card.notion_last_edited_at,
        anki_modified_at: ankiMod,
        notion_snapshot: { front: card.front, back: card.back },
        anki_snapshot: { front: ankiFront, back: ankiBack },
      });
      result.conflicts += 1;
      return;
    }

    if ((notionChanged || renderChanged) && ankiContentDiffers) {
      await ac.updateNoteFields(existing.anki_note_id, {
        [FRONT_FIELD_BASIC]: card.front,
        [BACK_FIELD_BASIC]: card.back,
      });
      await this.mappings.upsert({
        ankify_client_id: client.id,
        source_id: card.notion_block_id,
        source_type: existing.source_type,
        anki_note_id: existing.anki_note_id,
        deck_name: existing.deck_name,
        content_hash: contentHash,
      });
      result.updated += 1;
      return;
    }

    if (existing.content_hash !== contentHash && ankiContentDiffers) {
      await this.mappings.updateContentHash(
        client.id,
        card.notion_block_id,
        contentHash
      );
    } else if (existing.content_hash !== contentHash) {
      await this.mappings.upsert({
        ankify_client_id: client.id,
        source_id: card.notion_block_id,
        source_type: existing.source_type,
        anki_note_id: existing.anki_note_id,
        deck_name: existing.deck_name,
        content_hash: contentHash,
      });
    }

    result.unchanged += 1;
  }

  private async runFinalAnkiWebSync(
    ac: AnkiConnectClient,
    result: SyncNotionPageResult
  ): Promise<void> {
    if (result.created + result.updated === 0) {
      return;
    }
    try {
      await ac.sync();
      result.ankiWebSync = 'synced';
    } catch (syncError) {
      result.ankiWebSync = 'failed';
      result.ankiWebSyncError = (syncError as Error).message;
    }
  }

  private recordUnsupportedBlocks(types: string[]): void {
    if (this.unsupportedBlockRepo == null || types.length === 0) {
      return;
    }
    void this.unsupportedBlockRepo.record(types).catch((error) => {
      console.error('[ankify-sync] failed to record unsupported blocks', error);
    });
  }

  private async persistSyncLog(
    input: SyncNotionPageInput,
    client: AnkifyClient,
    result: SyncNotionPageResult,
    walk: SyncWalk
  ): Promise<void> {
    await this.logs
      .log({
        owner: input.owner,
        kind: 'dispatch',
        status: syncLogStatus(result),
        message: `notion-page sync ${input.trigger} for ${input.notionPageId} (created ${result.created}, updated ${result.updated}, conflicts ${result.conflicts})`,
        payload: {
          trigger: input.trigger,
          page_id: input.notionPageId,
          ankify_client_id: client.id,
          created: result.created,
          updated: result.updated,
          conflicts: result.conflicts,
          unchanged: result.unchanged,
          errors: result.errors,
          diagnostic: result.diagnostic,
          walk,
        },
      })
      .catch((e) => {
        console.error('[ankify-sync-log] failed to record sync', e);
      });
  }
}
