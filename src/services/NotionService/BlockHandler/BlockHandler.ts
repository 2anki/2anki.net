import {
  APIErrorCode,
  APIResponseError,
  isFullBlock,
  isFullPage,
  isHTTPResponseError,
  isNotionClientError,
} from '@notionhq/client';
import {
  AudioBlockObjectResponse,
  VideoBlockObjectResponse,
  BlockObjectResponse,
  FileBlockObjectResponse,
  GetBlockResponse,
  ImageBlockObjectResponse,
  ListBlockChildrenResponse,
  PageObjectResponse,
  PdfBlockObjectResponse,
  TableBlockObjectResponse,
} from '@notionhq/client/build/src/api-endpoints';

import getDeckName from '../../../lib/anki/getDeckname';
import { audioFileExtensionFromUrl } from '../../../lib/anki/format';
import { inferColumnMapping } from '../../../lib/notionDatabase/inferColumnMapping';
import sanitizeTags from '../../../lib/anki/sanitizeTags';
import { S3FileName, SuffixFrom } from '../../../lib/misc/file';
import getUniqueFileName from '../../../lib/misc/getUniqueFileName';
import Deck from '../../../lib/parser/Deck';
import { detectNotionApiMCQ } from '../../../lib/parser/findNotionToggleLists';
import { stripLeadingDeckNumbering } from '../../../lib/parser/helpers/stripLeadingDeckNumbering';
import Note from '../../../lib/parser/Note';
import type { EmptyDeckReason } from '../../../usecases/jobs/EmptyDeckError';
import { countEmptyBacks } from '../../../lib/parser/countEmptyBacks';
import { hasVisibleContent } from '../../../lib/parser/hasVisibleContent';
import ParserRules from '../../../lib/parser/ParserRules';
import CardOption from '../../../lib/parser/Settings';
import TagRegistry from '../../../lib/parser/TagRegistry';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import { buildDeckStyle } from '../../../lib/parser/buildDeckStyle';
import {
  wrapBlockWithColorClass,
  wrapWithColorClass,
} from '../../../lib/notion-render/richText';
import get16DigitRandomId from '../../../shared/helpers/get16DigitRandomId';
import NotionAPIWrapper from '../NotionAPIWrapper';
import type { IBlockRenderer } from './types';
import BlockColumn from '../blocks/lists/BlockColumn';
import { tableRowsToCards } from '../blocks/lists/BlockTable';
import { blockToStaticMarkup } from '../helpers/blockToStaticMarkup';
import { getRichTextFromBlock } from '../helpers/getRichTextFromBlock';
import { getToggleColor } from '../helpers/getToggleColor';
import { getToggleSummaryRichText } from '../helpers/getToggleSummaryRichText';
import { isToggleHeading } from '../helpers/isToggleHeading';
import { NotionDatabaseColumnsError } from '../helpers/NotionDatabaseColumnsError';
import { classifyBlock } from '../../../lib/parser/intent/classifyBlock';
import {
  buildHeadingContextMap,
  buildHeadingTagMap,
  HeadingContext,
} from './helpers/buildHeadingTagMap';
import {
  blocksPlainTextLength,
  induceNotesFromBlocks,
  NOTION_CANDIDATE_RULES,
} from './helpers/induceNotesFromBlocks';
import {
  InducedRescue,
  InducedRule,
  mergeInducedRescue,
} from '../../../lib/parser/induction/candidateRules';
import { runInduction } from '../../../lib/parser/induction/rankCandidates';
import {
  OFFER_ONLY_MIN_CARDS,
  OFFER_ONLY_RULES,
} from '../../../lib/parser/induction/induceCardsFromDom';
import { toSampleText } from '../../../lib/parser/induction/toSampleText';
import {
  mergeRescueCandidates,
  toRescueSample,
  type RescueCandidate,
  type StructureRescueRule,
} from '../../../types/RescueCandidate';
import {
  scoreCandidateDeck,
  type DeckScore,
} from '../../../lib/parser/scoreCandidateDeck';
import {
  ConversionTruncation,
  hasRuleBasedSubDecks,
  isTruncatedBlockFetch,
  ResolvedDatabasePath,
} from '../helpers/conversionTruncation';
import {
  downloadWithFreshUrlRetry,
  type MediaFetchOutcome,
} from '../helpers/downloadWithFreshUrlRetry';
import { downloadMediaOrSkip } from '../helpers/downloadMediaOrSkip';
import {
  NOTION_AUDIO_DOWNLOAD_LIMITS,
  NOTION_FILE_DOWNLOAD_LIMITS,
  NOTION_VIDEO_DOWNLOAD_LIMITS,
} from '../helpers/mediaDownloadLimits';
import {
  REMOTE_IMAGE_IDLE_TIMEOUT_MS,
  createRemoteImageDownloader,
} from '../helpers/downloadRemoteImage';
import { expandSyncedBlocks } from '../helpers/expandSyncedBlocks';
import { getAudioSourceType, getAudioUrl } from '../helpers/getAudioUrl';
import { getVideoUrl } from '../blocks/media/helpers/getVideoUrl';
import getClozeDeletionCard from '../helpers/getClozeDeletionCard';
import handleClozeDeletions from '../../../lib/parser/helpers/handleClozeDeletions';
import hasInlineClozeCode from '../../../lib/parser/helpers/hasInlineClozeCode';
import getColumns from '../helpers/getColumns';
import { getFileSourceType, getFileUrl } from '../helpers/getFileUrl';
import { getImageSourceType, getImageUrl } from '../helpers/getImageUrl';
import { isNotionDatabaseNotPageError } from '../helpers/isNotionDatabaseNotPageError';
import getInputCard from '../helpers/getInputCard';
import isColumnList from '../helpers/isColumnList';
import perserveNewlinesIfApplicable from '../helpers/preserveNewlinesIfApplicable';
import { renderBack, renderBackResilient } from '../helpers/renderBack';
import {
  isPageAccessLost,
  markPageAccessLost,
} from '../helpers/pageAccessLost';
import { stopsConversion } from '../helpers/stopsConversion';
import renderTextChildren from '../helpers/renderTextChildren';
import { toText } from './helpers/deckNameToText';
import getSubDeckName from './helpers/getSubDeckName';
import mergeChildPageSettings from './helpers/mergeChildPageSettings';
import RenderNotionLink from './RenderNotionLink';
import { ISettingsRepository } from '../../../data_layer/SettingsRepository';

interface ChosenRescue {
  rule: StructureRescueRule;
  original: Note[];
  cards: Note[];
  score: DeckScore;
}

interface DeferredChosenRescue extends ChosenRescue {
  deck: Deck;
}

interface EmptyCardsRescue {
  cards: Note[];
  chosen: ChosenRescue | null;
}

interface Finder {
  parentType: string;
  topLevelId: string;
  rules: ParserRules;
  decks: Deck[];
  parentName: string;
  frontField?: string;
  backField?: string;
  rescueRule?: StructureRescueRule;
}

const PAGE_LIKE_DECK_TYPES = new Set([
  'page',
  'database',
  'child_page',
  'child_database',
]);

// Blocks that the top-level walk turns into sub-decks or recurses into rather
// than cards. They are excluded when flattening a column layout so a child page
// nested in a column keeps its existing behaviour instead of becoming a sub-deck.
const NON_CARD_DECK_TYPES = new Set(['child_page', 'child_database']);

// The strict-order loop walks these on every plan, but its cards match the
// SUB_DECKS walk only when the deck rules include `page` and no block deck type.
const CHILD_PAGES_WALKED_IN_ORDER = 'child_page';

// How many database row pages the one-shot row-page walk considers, by plan.
// The free slice mirrors the spirit of the Ankify database walk's flat
// MAX_DATABASE_PAGES ceiling (250) while keeping free conversions cheap; it is
// defined locally so the converter does not pull the Ankify notion-render
// module graph into its load path for a constant.
const FREE_DATABASE_ROW_PAGES = 25;
const PAID_DATABASE_ROW_PAGES = 250;

// Per-conversion ceiling on Notion SDK operations the row-page walk may spend,
// counted at the API layer (NotionAPIWrapper.notionRequestCount) so every
// page/block fetch, pagination page, synced-block, table, column, child-page
// and single-block URL refresh counts, modelled on
// MAX_NESTED_TOGGLE_WRAPPER_FETCHES. The walk checks it between rows and inside
// the per-row toggle and child-page loops, so no new fetch starts once it is
// spent. Notion sustains very roughly 3 requests/second (and withRetry can turn
// one operation into up to three on a 429), so the paid 2000 is on the order of
// ten-plus minutes of Notion time worst case while the per-row heartbeat keeps
// the job off the 15-minute stale-reclaim path; free is kept small so a free
// conversion stays quick. A typical row page spends a handful of operations, so
// these clear ordinary databases and only bite pathological toggle density.
const FREE_DATABASE_ROW_WALK_FETCHES = 300;
const PAID_DATABASE_ROW_WALK_FETCHES = 2000;

// Give up the whole row-page walk after this many row pages fail back-to-back:
// a run of failures is a systemic problem (token, workspace), not one bad row.
const MAX_CONSECUTIVE_ROW_FAILURES = 3;

// A single row page that 404s or fails Notion validation is skipped; anything
// else (rate limiting, auth/restriction, a non-Notion error) is systemic and
// rethrown so the job fails honestly rather than silently dropping every row.
function isSkippableRowError(error: unknown): boolean {
  if (!(error instanceof APIResponseError)) {
    return false;
  }
  return (
    error.code === APIErrorCode.ObjectNotFound ||
    error.code === APIErrorCode.ValidationError
  );
}

function isNotionAccessError(error: unknown): error is APIResponseError {
  return (
    error instanceof APIResponseError &&
    (error.code === APIErrorCode.ObjectNotFound ||
      error.code === APIErrorCode.Unauthorized)
  );
}

function errorClassAndStatus(error: unknown): {
  error: string;
  status: number | undefined;
} {
  return {
    error: error instanceof Error ? error.name : typeof error,
    status: isHTTPResponseError(error) ? error.status : undefined,
  };
}

const PASSED_PAGE_ACCESS_CHECK_REUSE_MS = 30_000;

interface PageAccessState {
  inFlightCheck: Promise<void> | null;
  passedAt: number | null;
  unconfirmedFailure: boolean;
}

// Container blocks that Notion lets a user nest a toggle inside but which the
// top-level walk never recurses into, so a toggle wrapped in one was dropped
// from the deck (#4827). The upload path cards every toggle not nested inside
// another toggle regardless of its wrapper; `expandNestedToggles` restores that
// parity for these wrappers on the Notion-connected path.
const TOGGLE_CONTAINER_TYPES = new Set([
  'bulleted_list_item',
  'numbered_list_item',
  'callout',
]);

// `expandNestedToggles` costs one `getBlocks` per wrapper with children (Notion
// does not expose a child's type without fetching it), and free conversions
// bypass the block cache, so the recursion is bounded two ways: it descends at
// most one level below the page (a top-level wrapper and its direct children),
// and the whole conversion spends at most this many wrapper fetches before it
// stops expanding and leaves the rest of the wrappers as-is.
const NESTED_TOGGLE_MAX_DEPTH = 2;
const MAX_NESTED_TOGGLE_WRAPPER_FETCHES = 40;

// Opt-in `promote-nested-toggles` reads each card's children once more (the
// back-side render does not hand them back) and renders every nested toggle's
// own back. That is bounded the same way: toggles nest at most this deep and
// one conversion scans at most this many parents before leaving the rest as
// part of their parent card.
const PROMOTE_NESTED_TOGGLE_MAX_DEPTH = 3;
const MAX_PROMOTE_NESTED_TOGGLE_SCANS = 150;

interface PromotedToggleCard {
  block: BlockObjectResponse;
  name: string;
  back: string;
  emptyInNotion: boolean;
  tags: string[];
  media: string[];
}

interface BackSide {
  html: string | null;
  emptyInNotion: boolean;
  fetchFailed: boolean;
  answerUnshared: boolean;
}

const EMPTY_TEXT_BLOCK_TYPES = new Set([
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'bulleted_list_item',
  'numbered_list_item',
  'quote',
  'callout',
]);

const isEmptyTextBlock = (child: GetBlockResponse): boolean => {
  if (
    !isFullBlock(child) ||
    child.has_children ||
    !EMPTY_TEXT_BLOCK_TYPES.has(child.type)
  ) {
    return false;
  }
  const richText = getRichTextFromBlock(child);
  return (
    richText != null &&
    richText.every((item) => item.type === 'text' && !item.plain_text.trim())
  );
};

const isEmptyInNotion = (
  block: BlockObjectResponse,
  children: ListBlockChildrenResponse
): boolean => {
  if (!block.has_children) {
    return true;
  }
  return (
    !children.has_more &&
    children.results.length > 0 &&
    children.results.every(isEmptyTextBlock)
  );
};

const nonCollectingTagRegistry = () => new TagRegistry(() => false);

const isBasicCard = (card: Note): boolean =>
  !card.isValidMCQNote() &&
  !card.isValidClozeNote() &&
  !card.isValidInputNote();

function activeNonPageDeckTypes(rules: ParserRules): Set<string> {
  return new Set(
    rules.deckTypes().filter((type) => !PAGE_LIKE_DECK_TYPES.has(type))
  );
}

interface PlainTextItem {
  plain_text?: string;
}

function joinPlainText(items: PlainTextItem[]): string {
  return items
    .map((t) => t.plain_text ?? '')
    .filter((t) => t.length > 0)
    .join('<br>');
}

function extractRowText(property: unknown): string {
  if (property == null || typeof property !== 'object') return '';
  const p = property as {
    type?: string;
    title?: PlainTextItem[];
    rich_text?: PlainTextItem[];
  };
  if (p.type === 'title' && Array.isArray(p.title))
    return joinPlainText(p.title);
  if (p.type === 'rich_text' && Array.isArray(p.rich_text))
    return joinPlainText(p.rich_text);
  return '';
}

function notesFromRows(
  rows: unknown[],
  frontField: string,
  backField: string
): Note[] {
  return rows
    .map((row) => {
      const properties = (row as { properties?: Record<string, unknown> })
        .properties;
      if (properties == null) return null;
      const front = extractRowText(properties[frontField]);
      const back = extractRowText(properties[backField]);
      if (front === '' || back === '') return null;
      return new Note(front, back);
    })
    .filter((note): note is Note => note != null);
}

function orderedColumnPairs(
  columnNames: string[],
  triedFront: string,
  triedBack: string
): { frontField: string; backField: string }[] {
  const pairs: { frontField: string; backField: string }[] = [];
  for (const frontField of columnNames) {
    for (const backField of columnNames) {
      if (frontField === backField) continue;
      if (frontField === triedFront && backField === triedBack) continue;
      pairs.push({ frontField, backField });
    }
  }
  return pairs;
}

function headingTagsFor(
  blockId: string,
  headingTagMap: Map<string, string>
): string[] {
  const tag = headingTagMap.get(blockId);
  return tag ? [tag] : [];
}

function asPlainHeading(block: BlockObjectResponse): BlockObjectResponse {
  switch (block.type) {
    case 'heading_1':
      return {
        ...block,
        heading_1: { ...block.heading_1, is_toggleable: false },
      };
    case 'heading_2':
      return {
        ...block,
        heading_2: { ...block.heading_2, is_toggleable: false },
      };
    case 'heading_3':
      return {
        ...block,
        heading_3: { ...block.heading_3, is_toggleable: false },
      };
    case 'heading_4':
      return {
        ...block,
        heading_4: { ...block.heading_4, is_toggleable: false },
      };
    default:
      return block;
  }
}

function applyHierarchyFields(
  ankiNote: Note,
  blockId: string,
  headingContextMap: Map<string, HeadingContext>
): void {
  const context = headingContextMap.get(blockId);
  ankiNote.hierarchy = true;
  ankiNote.h1 = context?.h1 ?? '';
  ankiNote.h2 = context?.h2 ?? '';
  ankiNote.h3 = context?.h3 ?? '';
}

class BlockHandler implements IBlockRenderer {
  api: NotionAPIWrapper;

  exporter;

  firstPageTitle?: string;

  useAll: boolean = false;

  truncation?: ConversionTruncation;

  guessedColumnMapping?: { frontField: string; backField: string };

  inducedRule?: InducedRescue;

  // Structures an empty page could still be cut into, offered back on the
  // failed job so the person can pick one after seeing sample cards. Offer-only
  // rules are summed across every deck before the minimum applies, so the
  // count on the button is what picking it builds.
  get rescueCandidates(): RescueCandidate[] {
    return mergeRescueCandidates([
      this.offeredStructures,
      this.offeredOnly.filter(({ cards }) => cards >= OFFER_ONLY_MIN_CARDS),
    ]);
  }

  private offeredStructures: RescueCandidate[] = [];

  private readonly remoteImageDownloads = createRemoteImageDownloader();

  private offeredOnly: RescueCandidate[] = [];

  // A structure the person picked from that offer. Each empty deck builds it
  // aside, and the cards land only if the whole conversion made none on its
  // own, so a pick can never change a page next to one that has toggles.
  private chosenRescueRule?: StructureRescueRule;

  private deferredChosen: DeferredChosenRescue[] = [];

  // Blocks the top-level page walk fetched. Undefined until a page is walked,
  // so a database job never reads as an empty page.
  private pageBlockCount?: number;

  resolvedDatabasePath?: ResolvedDatabasePath;

  // Returns false to tell the database row-page walk the job is gone (cancelled
  // or reclaimed) and it should stop; anything else means keep going.
  heartbeat?: () => Promise<boolean | undefined | void>;

  // Optional override of the per-plan Notion-fetch budget for the database
  // row-page walk, so a test can lower it without faking thousands of fetches.
  maxRowWalkFetches?: number;

  // Absolute this.api.notionRequestCount at which the in-flight row-page walk
  // must stop issuing fetches; undefined when no walk is running.
  private rowWalkFetchCeiling?: number;

  private databaseRowPagesSkipped = 0;

  private databaseRowPagesErrored = 0;

  droppedImageAssetCount = 0;

  droppedAudioAssetCount = 0;

  droppedFileAssetCount = 0;

  oversizedAssetCount = 0;

  get droppedAssetCount(): number {
    return (
      this.droppedImageAssetCount +
      this.droppedAudioAssetCount +
      this.droppedFileAssetCount +
      this.oversizedAssetCount
    );
  }

  private countSkippedMedia(
    outcome: Exclude<MediaFetchOutcome, { kind: 'downloaded' }>,
    countUnavailable: () => void
  ): void {
    if (outcome.kind === 'over_limit') {
      this.oversizedAssetCount += 1;
    } else {
      countUnavailable();
    }
  }

  emptyBackCount = 0;

  // Toggles whose answer Notion did not send (a timeout or network error), kept
  // apart from emptyBackCount so a page with answers is never told it has none.
  backFetchFailedCount = 0;

  private readonly backFetchFailedNotes = new WeakSet<Note>();

  // Blank answers whose render hit a block the connection cannot read: the
  // answer may be in that block, so they do not prove the toggles are empty.
  private unsharedEmptyBackCount = 0;

  private readonly backUnsharedNotes = new WeakSet<Note>();

  cardCount = 0;

  cardsRemovedByUserFilter = 0;

  cherrySkippedCount = 0;

  blocksSeen = 0;

  private nestedToggleWrapperFetches = 0;

  private nestedToggleBudgetLogged = false;

  private promoteNestedToggleScans = 0;

  private promoteNestedToggleBudgetLogged = false;

  unsupportedBlockTypeCounts: Map<string, number> = new Map();

  get unsupportedBlockTypes(): string[] {
    const types: string[] = [];
    for (const [type, count] of this.unsupportedBlockTypeCounts) {
      for (let occurrence = 0; occurrence < count; occurrence += 1) {
        types.push(type);
      }
    }
    return types;
  }

  settings: CardOption;

  settingsRepository?: ISettingsRepository;

  owner?: string;

  tagRegistry: TagRegistry;

  private headingTags = false;

  private rootPageId: string | null = null;

  private readonly pageAccess: PageAccessState = {
    inFlightCheck: null,
    passedAt: null,
    unconfirmedFailure: false,
  };

  constructor(
    exporter: CustomExporter,
    api: NotionAPIWrapper,
    settings: CardOption,
    settingsRepository?: ISettingsRepository,
    owner?: string
  ) {
    this.exporter = exporter;
    this.api = api;
    this.settings = settings;
    this.settingsRepository = settingsRepository;
    this.owner = owner;
    this.tagRegistry = new TagRegistry(
      () => this.settings.useTags && !this.headingTags
    );
  }

  private applyDeckNameNumbering(name: string): string {
    return this.settings.removeDeckNameNumbering
      ? stripLeadingDeckNumbering(name)
      : name;
  }

  private async resolvePageSettings(pageId: string): Promise<CardOption> {
    if (!this.settingsRepository || this.owner == null) {
      return this.settings;
    }
    const childSettings = await this.settingsRepository.loadIfExists(
      this.owner,
      pageId
    );
    if (!childSettings) {
      return this.settings;
    }
    return mergeChildPageSettings(this.settings, childSettings);
  }

  async embedImage(c: BlockObjectResponse): Promise<string> {
    const image = c as ImageBlockObjectResponse;
    const url = getImageUrl(image);
    if (!this.settings.embedImages || this.settings.isTextOnlyBack || !url) {
      return '';
    }

    const suffix = SuffixFrom(S3FileName(url));
    const newName = getUniqueFileName(url) + (suffix ?? '');
    const outcome = await downloadWithFreshUrlRetry({
      api: this.api,
      blockId: image.id,
      url,
      sourceType: getImageSourceType(image),
      extractFreshUrl: (fresh) =>
        getImageUrl(fresh as ImageBlockObjectResponse),
      download: (imageUrl) =>
        this.remoteImageDownloads(imageUrl, REMOTE_IMAGE_IDLE_TIMEOUT_MS),
    });
    if (outcome.kind !== 'downloaded') {
      this.countSkippedMedia(outcome, () => {
        this.droppedImageAssetCount += 1;
      });
      return '';
    }
    this.exporter.addMedia(newName, outcome.contents);
    return `<img src="${newName}" />${this.renderImageCaption(image)}`;
  }

  private renderImageCaption(image: ImageBlockObjectResponse): string {
    const html = renderTextChildren(image.image.caption, this.settings);
    return html === '' ? '' : `<figcaption>${html}</figcaption>`;
  }

  async embedAudioFile(c: AudioBlockObjectResponse): Promise<string> {
    const url = getAudioUrl(c);
    if (this.settings.isTextOnlyBack || !url) {
      return '';
    }
    const newName = getUniqueFileName(url) + audioFileExtensionFromUrl(url);

    const outcome = await downloadWithFreshUrlRetry({
      api: this.api,
      blockId: c.id,
      url,
      sourceType: getAudioSourceType(c),
      extractFreshUrl: (fresh) =>
        getAudioUrl(fresh as AudioBlockObjectResponse),
      download: (audioUrl) =>
        downloadMediaOrSkip(audioUrl, NOTION_AUDIO_DOWNLOAD_LIMITS),
    });
    if (outcome.kind !== 'downloaded') {
      this.countSkippedMedia(outcome, () => {
        this.droppedAudioAssetCount += 1;
      });
      return '';
    }
    this.exporter.addMedia(newName, outcome.contents);
    return `[sound:${newName}]`;
  }

  // A video uploaded to Notion is a signed link that dies after an hour, so
  // the file is bundled and played from the deck instead of embedded by link.
  async embedVideoFile(c: VideoBlockObjectResponse): Promise<string> {
    const url = getVideoUrl(c);
    if (this.settings.isTextOnlyBack || !url) {
      return '';
    }
    const suffix = SuffixFrom(S3FileName(url));
    const newName = getUniqueFileName(url) + (suffix ?? '.mp4');
    const outcome = await downloadWithFreshUrlRetry({
      api: this.api,
      blockId: c.id,
      url,
      sourceType: 'file',
      extractFreshUrl: (fresh) =>
        getVideoUrl(fresh as VideoBlockObjectResponse),
      download: (videoUrl) =>
        downloadMediaOrSkip(videoUrl, NOTION_VIDEO_DOWNLOAD_LIMITS),
    });
    if (outcome.kind !== 'downloaded') {
      this.countSkippedMedia(outcome, () => {
        this.droppedFileAssetCount += 1;
      });
      return '';
    }
    this.exporter.addMedia(newName, outcome.contents);
    return `<video controls src="${newName}"></video>`;
  }

  async embedFile(
    block: FileBlockObjectResponse | PdfBlockObjectResponse
  ): Promise<string> {
    const url = getFileUrl(block);
    if (this.settings.isTextOnlyBack || !url) {
      return '';
    }
    const newName = getUniqueFileName(url);
    const outcome = await downloadWithFreshUrlRetry({
      api: this.api,
      blockId: block.id,
      url,
      sourceType: getFileSourceType(block),
      extractFreshUrl: (fresh) =>
        getFileUrl(fresh as FileBlockObjectResponse | PdfBlockObjectResponse),
      download: (fileUrl) =>
        downloadMediaOrSkip(fileUrl, NOTION_FILE_DOWNLOAD_LIMITS),
    });
    if (outcome.kind !== 'downloaded') {
      this.countSkippedMedia(outcome, () => {
        this.droppedFileAssetCount += 1;
      });
      return '';
    }
    this.exporter.addMedia(newName, outcome.contents);
    return `<embed src="${newName}" />`;
  }

  async getToggleFrontMedia(block: BlockObjectResponse): Promise<string> {
    const children = await this.api.getBlocks({
      createdAt: block.created_time,
      lastEditedAt: block.last_edited_time,
      id: block.id,
      all: this.useAll,
      type: block.type,
    });
    const first = children.results[0];
    if (first == null || !isFullBlock(first)) {
      return '';
    }
    if (first.type === 'image' || first.type === 'audio') {
      return blockToStaticMarkup(this, first);
    }
    return '';
  }

  private async fetchBackSideChildren(block: BlockObjectResponse): Promise<{
    requestChildren: Awaited<ReturnType<typeof expandSyncedBlocks>>;
    response: ListBlockChildrenResponse;
  }> {
    const response = await this.api.getBlocks({
      createdAt: block.created_time,
      lastEditedAt: block.last_edited_time,
      id: block.id,
      all: this.useAll,
      type: block.type,
    });
    this.recordNestedTruncation(response);
    const requestChildren = await expandSyncedBlocks(
      response.results,
      this.api,
      this.useAll
    );
    return { requestChildren, response };
  }

  // Every toggle nested inside this one with something inside it, as its own
  // card (title as the front, its body as the back). The parent keeps its card
  // with the nested toggles in its back, so this only adds cards. A toggle
  // with an empty body is skipped so no blank-back card is added (#4932).
  private async promotedNestedToggleCards(
    parent: BlockObjectResponse,
    depth = 1
  ): Promise<PromotedToggleCard[]> {
    if (depth > PROMOTE_NESTED_TOGGLE_MAX_DEPTH) {
      return [];
    }
    if (this.promoteNestedToggleScans >= MAX_PROMOTE_NESTED_TOGGLE_SCANS) {
      if (!this.promoteNestedToggleBudgetLogged) {
        this.promoteNestedToggleBudgetLogged = true;
        console.warn(
          `[promote-nested-toggles] scan budget of ${MAX_PROMOTE_NESTED_TOGGLE_SCANS} reached, leaving remaining nested toggles in their parent card`
        );
      }
      return [];
    }
    this.promoteNestedToggleScans += 1;
    let children: Awaited<ReturnType<typeof this.fetchBackSideChildren>>;
    try {
      children = await this.fetchBackSideChildren(parent);
    } catch (error: unknown) {
      if (stopsConversion(error, this.api)) {
        throw error;
      }
      return [];
    }
    const promoted: PromotedToggleCard[] = [];
    for (const child of children.requestChildren) {
      if (!isFullBlock(child) || !child.has_children) {
        continue;
      }
      const summary = getToggleSummaryRichText(child);
      if (!summary) {
        continue;
      }
      const name = renderTextChildren(
        summary,
        this.settings,
        this.tagRegistry
      ).replaceAll('\n', '<br />');
      const { html: back, emptyInNotion } = await this.renderBackSide(child);
      const tags = this.tagRegistry.tags();
      this.tagRegistry.clear();
      const media = this.exporter.media;
      this.exporter.media = [];
      if (name && back?.trim()) {
        promoted.push({
          block: child,
          name: wrapWithColorClass(getToggleColor(child), name),
          back: wrapBlockWithColorClass(getToggleColor(child), back),
          emptyInNotion,
          tags,
          media,
        });
      }
      promoted.push(
        ...(await this.promotedNestedToggleCards(child, depth + 1))
      );
    }
    return promoted;
  }

  /**
   * Retrieve the back side of a toggle
   * @param block
   * @param handleChildren
   * @returns
   */
  async getBackSide(
    block: BlockObjectResponse,
    handleChildren?: boolean
  ): Promise<string | null> {
    return (await this.renderBackSide(block, handleChildren)).html;
  }

  // A back side that Notion calls missing, or a token it no longer accepts, can
  // mean the page stopped being shared while the conversion ran: one job lost
  // access 24 minutes in and delivered a deck without most of its backs. Ask
  // for the page itself; when that fails the same way, the conversion fails
  // with Notion's error instead of finishing as a partial deck.
  private async throwIfPageAccessLost(fetchError: unknown): Promise<void> {
    if (this.rootPageId == null || !isNotionAccessError(fetchError)) {
      return;
    }
    if (this.pageAccessRecentlyConfirmed()) {
      this.pageAccess.unconfirmedFailure = true;
      return;
    }
    if (this.pageAccess.inFlightCheck != null) {
      this.pageAccess.unconfirmedFailure = true;
    }
    await this.sharedPageAccessCheck(this.rootPageId);
  }

  private async confirmPageAccessAfterUnconfirmedFailure(): Promise<void> {
    if (this.rootPageId == null || !this.pageAccess.unconfirmedFailure) {
      return;
    }
    this.pageAccess.unconfirmedFailure = false;
    await this.confirmPageAccess(this.rootPageId);
  }

  private pageAccessRecentlyConfirmed(): boolean {
    const { passedAt } = this.pageAccess;
    return (
      passedAt != null &&
      Date.now() - passedAt < PASSED_PAGE_ACCESS_CHECK_REUSE_MS
    );
  }

  private async sharedPageAccessCheck(rootPageId: string): Promise<void> {
    const check = (this.pageAccess.inFlightCheck ??=
      this.checkPageAccessOrSkip(rootPageId));
    try {
      await check;
    } finally {
      if (this.pageAccess.inFlightCheck === check) {
        this.pageAccess.inFlightCheck = null;
      }
    }
  }

  private async checkPageAccessOrSkip(rootPageId: string): Promise<void> {
    try {
      await this.confirmPageAccess(rootPageId);
    } catch (pageError: unknown) {
      if (isPageAccessLost(pageError)) {
        throw pageError;
      }
      this.pageAccess.unconfirmedFailure = true;
    }
  }

  private async confirmPageAccess(rootPageId: string): Promise<void> {
    try {
      await this.api.getPage(rootPageId);
      this.pageAccess.passedAt = Date.now();
    } catch (pageError: unknown) {
      if (isNotionAccessError(pageError)) {
        markPageAccessLost(pageError);
      } else {
        console.warn(
          '[notion] page access check failed',
          errorClassAndStatus(pageError)
        );
      }
      throw pageError;
    }
  }

  private async renderBackSide(
    block: BlockObjectResponse,
    handleChildren?: boolean
  ): Promise<BackSide> {
    const forbiddenBefore = this.api.forbiddenResponseCount;
    const answerUnshared = () =>
      this.api.forbiddenResponseCount > forbiddenBefore;
    let children: Awaited<ReturnType<typeof this.fetchBackSideChildren>>;
    try {
      children = await this.fetchBackSideChildren(block);
    } catch (fetchError: unknown) {
      await this.throwIfPageAccessLost(fetchError);
      if (stopsConversion(fetchError, this.api)) {
        throw fetchError;
      }
      if (isNotionClientError(fetchError)) {
        console.warn('[notion] back side fetch failed', {
          blockId: block.id,
          error: fetchError.name,
          code: fetchError.code,
          status: isHTTPResponseError(fetchError)
            ? fetchError.status
            : undefined,
        });
      } else {
        console.info('Get back side failed');
        console.error(fetchError);
      }
      return {
        html: null,
        emptyInNotion: false,
        fetchFailed: true,
        answerUnshared: false,
      };
    }
    const emptyInNotion = isEmptyInNotion(block, children.response);

    try {
      const html = await renderBack(
        this,
        children.requestChildren,
        children.response,
        handleChildren
      );
      return {
        html,
        emptyInNotion,
        fetchFailed: false,
        answerUnshared: answerUnshared(),
      };
    } catch (renderError: unknown) {
      if (stopsConversion(renderError, this.api)) {
        throw renderError;
      }
      console.info(
        `Back side render failed for block ${block.id}, retrying with fresh block content`
      );
      try {
        children = await this.fetchBackSideChildren(block);
        const html = await renderBack(
          this,
          children.requestChildren,
          children.response,
          handleChildren
        );
        return {
          html,
          emptyInNotion: false,
          fetchFailed: false,
          answerUnshared: answerUnshared(),
        };
      } catch (retryError: unknown) {
        if (stopsConversion(retryError, this.api)) {
          throw retryError;
        }
        console.warn(
          `Back side media unrecoverable for block ${block.id}; delivering recoverable content with a placeholder`,
          retryError
        );
        const html = await renderBackResilient(
          this,
          children.requestChildren,
          children.response,
          handleChildren
        );
        return {
          html,
          emptyInNotion: false,
          fetchFailed: false,
          answerUnshared: answerUnshared(),
        };
      }
    }
  }

  __notionLink(
    id: string,
    notionBaseLink: string | undefined
  ): string | undefined {
    return notionBaseLink
      ? `${notionBaseLink}#${id.replace(/-/g, '')}`
      : undefined;
  }

  private appendsNotionLink(
    note: Note,
    isBasicAndEmptyInNotion: boolean
  ): boolean {
    if (!this.settings.addNotionLink || note.mcq) {
      return false;
    }
    return (
      !isBasicAndEmptyInNotion ||
      note.hasClozeDeletion() ||
      hasVisibleContent(note.back)
    );
  }

  recordUnsupportedBlockType(type: string): void {
    this.unsupportedBlockTypeCounts.set(
      type,
      (this.unsupportedBlockTypeCounts.get(type) ?? 0) + 1
    );
  }

  // The convention is column one asks and column two answers, so the front is
  // that first column alone, not the whole layout that blockToStaticMarkup
  // renders for a column_list everywhere else. Both columns come from one
  // fetch; asking for them separately repeated the same request.
  private async buildColumnListCard(
    columnListId: string
  ): Promise<{ name: string; back: string | null }> {
    const [first, second] = await getColumns(columnListId, this);
    return {
      name: first ? await BlockColumn(first, this) : '',
      back: second ? await BlockColumn(second, this) : null,
    };
  }

  async getFlashcards(
    rules: ParserRules,
    flashcardBlocks: GetBlockResponse[],
    tags: string[],
    notionBaseLink: string | undefined,
    headingTagMap: Map<string, string> = new Map(),
    headingContextMap: Map<string, HeadingContext> = new Map()
  ): Promise<Note[]> {
    const hierarchyEnabled = this.settings.template === 'hierarchy';
    let cards = [];
    let counter = 0;

    for (const block of flashcardBlocks) {
      this.tagRegistry.clear();
      if (this.rowWalkBudgetSpent()) {
        break;
      }
      this.blocksSeen += 1;
      if (isFullBlock(block) && block.type === 'table') {
        const tableBlock = block as TableBlockObjectResponse;
        const tableChildren = await this.api.getBlocks({
          createdAt: tableBlock.created_time,
          lastEditedAt: tableBlock.last_edited_time,
          id: tableBlock.id,
          all: this.useAll,
          type: tableBlock.type,
        });
        this.recordNestedTruncation(tableChildren);
        const tableCards = tableRowsToCards(tableBlock, tableChildren, this);
        for (const {
          front,
          back: tableBack,
          isCloze,
          tags: rowTags,
        } of tableCards) {
          const ankiNote = new Note(front, tableBack);
          ankiNote.cloze = isCloze;
          ankiNote.media = this.exporter.media;
          ankiNote.notionLink = this.__notionLink(
            tableBlock.id,
            notionBaseLink
          );
          ankiNote.notionId = this.settings.useNotionId
            ? tableBlock.id
            : undefined;
          ankiNote.tags =
            rules.TAGS === 'heading'
              ? headingTagsFor(tableBlock.id, headingTagMap)
              : rowTags;
          ankiNote.number = counter++;
          if (hierarchyEnabled) {
            applyHierarchyFields(ankiNote, tableBlock.id, headingContextMap);
          }
          cards.push(ankiNote);
        }
        this.tagRegistry.clear();
        continue;
      }

      let name: string;
      let back: null | string = '';
      let emptyInNotion = false;
      let backFetchFailed = false;
      let backUnshared = false;

      const fullBlock = isFullBlock(block) ? block : null;
      const toggleSummary = fullBlock
        ? getToggleSummaryRichText(fullBlock)
        : null;
      if (fullBlock && toggleSummary) {
        // Always preserve newlines in toggle summaries by converting \n to <br />
        name = renderTextChildren(
          toggleSummary,
          this.settings,
          this.tagRegistry
        ).replaceAll('\n', '<br />');
        if (!name) {
          name = await this.getToggleFrontMedia(fullBlock);
        }
        const backSide = await this.renderBackSide(fullBlock);
        back = backSide.html;
        emptyInNotion = backSide.emptyInNotion;
        backFetchFailed = backSide.fetchFailed;
        backUnshared = backSide.answerUnshared;
        const toggleColor = getToggleColor(fullBlock);
        if (name) {
          name = wrapWithColorClass(toggleColor, name);
        }
        if (back) {
          back = wrapBlockWithColorClass(toggleColor, back);
        }
      } else if (isColumnList(block) && rules.useColums()) {
        const card = await this.buildColumnListCard(block.id);
        name = card.name;
        back = card.back;
      } else {
        name = await blockToStaticMarkup(this, block as BlockObjectResponse);
        const backSide = await this.renderBackSide(
          block as BlockObjectResponse
        );
        back = backSide.html;
        backFetchFailed = backSide.fetchFailed;
        backUnshared = backSide.answerUnshared;
      }

      if (!name) {
        console.debug('name is not valid for front, skipping', name, back);
        this.tagRegistry.clear();
        continue;
      }

      const ankiNote = new Note(name, back ?? '');
      ankiNote.media = this.exporter.media;
      if (backFetchFailed) {
        this.backFetchFailedNotes.add(ankiNote);
      }
      if (backUnshared) {
        this.backUnsharedNotes.add(ankiNote);
      }
      let isBasicType = true;
      if (this.settings.mcqEnabled && back) {
        const mcq = detectNotionApiMCQ(back);
        if (mcq.isMcqShape && mcq.correctIndex >= 0) {
          isBasicType = false;
          ankiNote.mcq = true;
          ankiNote.options = mcq.options;
          ankiNote.correctIndices = [mcq.correctIndex];
          ankiNote.back = '';
        }
      }
      // Look for cloze deletion cards
      if (!ankiNote.mcq && this.settings.isCloze) {
        const clozeCard = getClozeDeletionCard(block, this.tagRegistry);
        if (clozeCard) {
          isBasicType = false;
          ankiNote.copyValues(clozeCard);
        } else if (
          back &&
          this.settings.clozeFromToggleContent &&
          hasInlineClozeCode(back)
        ) {
          isBasicType = false;
          ankiNote.cloze = true;
          ankiNote.name = handleClozeDeletions(back);
          ankiNote.back = name;
          back = name;
        }
      }
      // Look for input cards
      if (!ankiNote.mcq && this.settings.useInput) {
        const inputCard = getInputCard(rules, block, this.tagRegistry);
        if (inputCard) {
          isBasicType = false;
          ankiNote.copyValues(inputCard);
        }
      }

      if (!ankiNote.mcq) {
        ankiNote.back = back || '';
      }
      ankiNote.notionLink = this.__notionLink(block.id, notionBaseLink);
      if (this.appendsNotionLink(ankiNote, isBasicType && emptyInNotion)) {
        ankiNote.back += RenderNotionLink(ankiNote.notionLink!, this);
      }
      ankiNote.notionId = block.id;
      ankiNote.media = this.exporter.media;
      this.exporter.media = [];

      const tr = this.tagRegistry;
      ankiNote.tags =
        rules.TAGS === 'heading'
          ? headingTagsFor(block.id, headingTagMap)
          : tr.tags();
      ankiNote.number = counter++;
      if (hierarchyEnabled && isBasicType) {
        applyHierarchyFields(ankiNote, block.id, headingContextMap);
      }

      ankiNote.name = perserveNewlinesIfApplicable(
        ankiNote.name,
        this.settings
      );
      if (ankiNote.back) {
        ankiNote.back = perserveNewlinesIfApplicable(
          ankiNote.back,
          this.settings
        );
      }

      cards.push(ankiNote);

      const refreshIconRequested = ankiNote.hasRefreshIcon();
      if (
        !this.settings.isCherry &&
        (this.settings.basicReversed || refreshIconRequested) &&
        isBasicType
      ) {
        cards.push(ankiNote.reversed(ankiNote));
      }
      if (this.settings.reversed && isBasicType) {
        const swapped = ankiNote.back;
        ankiNote.back = ankiNote.name;
        ankiNote.name = swapped;
      }
      if (refreshIconRequested) {
        ankiNote.stripRefreshIcon();
      }
      tr.clear();

      if (
        this.settings.promoteNestedToggles &&
        !this.settings.isCherry &&
        fullBlock &&
        toggleSummary
      ) {
        for (const nested of await this.promotedNestedToggleCards(fullBlock)) {
          const nestedNote = new Note(nested.name, nested.back);
          nestedNote.media = nested.media;
          nestedNote.notionLink = this.__notionLink(
            nested.block.id,
            notionBaseLink
          );
          nestedNote.notionId = nested.block.id;
          if (this.appendsNotionLink(nestedNote, nested.emptyInNotion)) {
            nestedNote.back += RenderNotionLink(nestedNote.notionLink!, this);
          }
          nestedNote.name = perserveNewlinesIfApplicable(
            nestedNote.name,
            this.settings
          );
          nestedNote.back = perserveNewlinesIfApplicable(
            nestedNote.back,
            this.settings
          );
          nestedNote.tags =
            rules.TAGS === 'heading'
              ? headingTagsFor(nested.block.id, headingTagMap)
              : nested.tags;
          nestedNote.number = counter++;
          cards.push(nestedNote);
          if (this.settings.basicReversed) {
            cards.push(nestedNote.reversed(nestedNote));
          }
          if (this.settings.reversed) {
            const swapped = nestedNote.back;
            nestedNote.back = nestedNote.name;
            nestedNote.name = swapped;
          }
        }
      }
    }

    const beforeUserFilter = cards.length;
    if (this.settings.isCherry) {
      cards = cards.filter((c) => c.hasCherry());
      this.cherrySkippedCount += beforeUserFilter - cards.length;
    }
    if (this.settings.isAvocado) {
      cards = cards.filter((c) => !c.hasAvocado());
    }
    this.cardsRemovedByUserFilter += beforeUserFilter - cards.length;

    if (this.settings.useTags && tags.length > 0) {
      cards.forEach((c) => {
        c.tags ||= [];
        c.tags = [...new Set(tags.concat(sanitizeTags(c.tags)))];
      });
    }

    this.cardCount += cards.length;
    this.emptyBackCount += this.countAnswerlessCards(cards);
    this.unsharedEmptyBackCount += this.countUnsharedAnswerlessCards(cards);
    this.backFetchFailedCount += this.countBackFetchFailures(cards);

    return cards; // .filter((c) => !c.isValid());
  }

  private countAnswerlessCards(cards: Note[]): number {
    return countEmptyBacks(
      cards,
      (c) => c.back,
      (c) => c.name,
      (c) => isBasicCard(c) && !this.backFetchFailedNotes.has(c)
    );
  }

  private countUnsharedAnswerlessCards(cards: Note[]): number {
    return countEmptyBacks(
      cards,
      (c) => c.back,
      (c) => c.name,
      (c) =>
        isBasicCard(c) &&
        !this.backFetchFailedNotes.has(c) &&
        this.backUnsharedNotes.has(c)
    );
  }

  private countBackFetchFailures(cards: Note[]): number {
    return cards.filter(
      (c) => isBasicCard(c) && this.backFetchFailedNotes.has(c)
    ).length;
  }

  // Why a Notion conversion produced no cards, from counters the page walk
  // already kept. A cherry-pick or skip filter that emptied the deck wins
  // first, then a page walk that fetched nothing, then answers Notion did
  // not send. Toggles that were read with blank answers win over the free
  // plan's block limit and blocks the connection cannot read, because
  // upgrading or sharing would still leave those answers blank; the limit
  // and sharing are named only when no blank answer was read. A blank answer
  // whose own render hit an unreadable block is not read as blank. Only then
  // does a page with no flashcard-shaped block read as no_toggles. Blocks
  // seen but no cards kept, with no filter, stays honest as unknown.
  emptyDeckReason(): EmptyDeckReason {
    if (this.cardsRemovedByUserFilter > 0) {
      return 'all_filtered';
    }
    if (this.blocksSeen === 0 && this.walkedAnEmptyPage()) {
      return 'no_content';
    }
    if (this.backFetchFailedCount > 0) {
      return 'answers_not_loaded';
    }
    const blankAnswersRead = this.emptyBackCount - this.unsharedEmptyBackCount;
    if (this.truncation != null && blankAnswersRead === 0) {
      return 'truncated';
    }
    if (this.api.forbiddenBlockCount > 0 && blankAnswersRead === 0) {
      return 'not_shared';
    }
    if (this.blocksSeen === 0) {
      return 'no_toggles';
    }
    if (this.emptyBackCount > 0) {
      return 'empty_answers';
    }
    return 'unknown';
  }

  // Notion returns no blocks both for a page with nothing on it and for one
  // whose content the connection cannot read, so the advice differs from a
  // page of prose that simply has no toggles.
  private walkedAnEmptyPage(): boolean {
    return this.resolvedDatabasePath == null && this.pageBlockCount === 0;
  }

  async findFlashcards(locator: Finder): Promise<Deck[]> {
    this.rootPageId = locator.parentType === 'page' ? locator.topLevelId : null;
    this.pageAccess.passedAt = null;
    this.pageAccess.unconfirmedFailure = false;
    this.headingTags = locator.rules.TAGS === 'heading';
    this.chosenRescueRule = locator.rescueRule;
    this.deferredChosen = [];
    this.api.inConversion = true;
    this.api.beforeRetryWait = () => this.sendHeartbeat();
    try {
      const decks = await this.findDecks(locator);
      await this.confirmPageAccessAfterUnconfirmedFailure();
      this.applyChosenRescue(decks);
      return decks;
    } finally {
      this.api.inConversion = false;
      this.api.beforeRetryWait = undefined;
      this.rootPageId = null;
    }
  }

  // The picked rule replaces the empty decks only when no deck in the whole
  // conversion has a usable card; otherwise the page already makes a deck and
  // the pick is ignored.
  private applyChosenRescue(decks: Deck[]): void {
    const deferred = this.deferredChosen;
    this.deferredChosen = [];
    if (
      deferred.length === 0 ||
      decks.some((deck) => Deck.hasUsableCards(deck.cards))
    ) {
      return;
    }
    for (const { deck, rule, original, cards, score } of deferred) {
      this.discountCards(original);
      this.accountForRescuedCards(cards);
      deck.cards = cards;
      this.recordInducedRule({ rule, outcome: 'rescue_chosen', score });
    }
  }

  private deferChosenRescue(deck: Deck, chosen: ChosenRescue | null): void {
    if (chosen != null) {
      this.deferredChosen.push({ ...chosen, deck });
    }
  }

  private async findDecks(locator: Finder): Promise<Deck[]> {
    const { parentType, topLevelId, rules, decks } = locator;
    if (parentType === 'page') {
      try {
        return await this.findFlashcardsFromPage(locator);
      } catch (error) {
        if (isNotionDatabaseNotPageError(error)) {
          this.rootPageId = null;
          return this.findFlashcardsFromDatabaseRows(locator, true);
        }
        throw error;
      }
    }
    if (
      parentType === 'notion-database' ||
      parentType === 'database' ||
      parentType === 'data_source'
    ) {
      return this.findFlashcardsFromDatabaseRows(locator);
    }
    console.error(`[notion] unsupported parentType: ${parentType}`);
    return [];
  }

  async findFlashcardsFromDatabaseRows(
    locator: Finder,
    viaPageLinkSelfHeal = false
  ): Promise<Deck[]> {
    this.resolvedDatabasePath = { viaPageLinkSelfHeal };
    const { topLevelId, decks } = locator;
    const dbResult = await this.api.queryDatabase(topLevelId, true);
    const database = await this.api.getDatabase(topLevelId);
    const dbName = await this.api.getDatabaseTitle(database, this.settings);

    const firstRow = dbResult.results[0] as
      | { properties?: Record<string, unknown> }
      | undefined;
    const columnNames =
      firstRow?.properties != null ? Object.keys(firstRow.properties) : [];

    let frontField = locator.frontField;
    let backField = locator.backField;
    const explicitFields =
      locator.frontField != null || locator.backField != null;

    if (frontField == null || backField == null) {
      const inferred = inferColumnMapping(columnNames);
      if (inferred.ambiguous) {
        frontField = columnNames[0];
        backField = columnNames[1];
        if (frontField != null && backField != null) {
          this.guessedColumnMapping = { frontField, backField };
        }
      } else {
        frontField = inferred.frontField ?? undefined;
        backField = inferred.backField ?? undefined;
      }
    }

    if (
      frontField == null ||
      backField == null ||
      !columnNames.includes(frontField) ||
      !columnNames.includes(backField)
    ) {
      if (!explicitFields) {
        const emptyBacksBeforeWalk = this.emptyBackCount;
        const backFetchFailuresBeforeWalk = this.backFetchFailedCount;
        const walked = await this.tryRowPageWalk(
          dbResult.results,
          dbName,
          locator.rules,
          viaPageLinkSelfHeal,
          decks
        );
        if (walked != null) {
          return walked;
        }
        // The row pages hold toggles with no answer that could be used: the
        // columns are not the problem, so end empty and let the reason say
        // whether the answers were blank or did not load.
        if (
          this.emptyBackCount > emptyBacksBeforeWalk ||
          this.backFetchFailedCount > backFetchFailuresBeforeWalk
        ) {
          decks.push(
            new Deck(
              dbName,
              [],
              undefined,
              buildDeckStyle(this.settings),
              get16DigitRandomId(),
              this.settings
            )
          );
          return decks;
        }
      }
      throw new NotionDatabaseColumnsError(columnNames, {
        frontField: locator.frontField,
        backField: locator.backField,
      });
    }

    let notes = notesFromRows(
      dbResult.results,
      frontField,
      backField as string
    );

    // The mapping can name two columns that every row leaves blank — a status
    // or owner field, say — which reads as "this database has no cards." The
    // rows are already in memory, so try the other pairs before giving up.
    if (notes.length === 0) {
      for (const candidate of orderedColumnPairs(
        columnNames,
        frontField,
        backField
      )) {
        const rescued = notesFromRows(
          dbResult.results,
          candidate.frontField,
          candidate.backField
        );
        if (rescued.length > 0) {
          notes = rescued;
          this.guessedColumnMapping = candidate;
          break;
        }
      }
    }

    // Columns resolve but no pair yields a card — a title plus only non-text
    // columns, e.g. Name + a multi_select — so the content lives in the row
    // pages, not the columns. Walk them before shipping an empty deck, the
    // same auto-infer-only fallback as the no-column case above.
    if (notes.length === 0 && !explicitFields) {
      const walked = await this.tryRowPageWalk(
        dbResult.results,
        dbName,
        locator.rules,
        viaPageLinkSelfHeal,
        decks
      );
      if (walked != null) {
        return walked;
      }
    }

    const deck = new Deck(
      dbName,
      Deck.CleanCards(notes),
      undefined,
      buildDeckStyle(this.settings),
      get16DigitRandomId(),
      this.settings
    );
    decks.push(deck);
    return decks;
  }

  // Walks the database's row pages into one sub-deck each and, when any produced
  // a card, finalizes the conversion as a row-page walk: the two-column mapping
  // is abandoned (guessedColumnMapping cleared), the resolved-path signal
  // records the walk and how many rows it left out, and the sub-decks are
  // appended. Returns null when the row pages held no cards, so the caller falls
  // back to its column-error or empty-deck behaviour; before returning null it
  // resets the side effects the walk may have leaked into the handler so the
  // caller's own conversion is accounted cleanly. blocksSeen, emptyBackCount
  // and backFetchFailedCount are left as the walk set them on purpose: they are
  // what lets an all-blank walk fail with the empty_answers reason, and one
  // whose answers did not load fail with answers_not_loaded.
  private async tryRowPageWalk(
    rows: unknown[],
    databaseName: string,
    rules: ParserRules,
    viaPageLinkSelfHeal: boolean,
    decks: Deck[]
  ): Promise<Deck[] | null> {
    const snapshot = {
      truncation: this.truncation,
      inducedRule: this.inducedRule,
      firstPageTitle: this.firstPageTitle,
      forbiddenBlocks: this.api.captureForbiddenBlocks(),
      unsupportedBlockTypeCounts: new Map(this.unsupportedBlockTypeCounts),
    };
    const rowPageDecks = await this.findFlashcardsFromDatabaseRowPages(
      rows,
      databaseName,
      rules
    );
    if (!rowPageDecks.some((rowDeck) => rowDeck.cards.length > 0)) {
      this.truncation = snapshot.truncation;
      this.inducedRule = snapshot.inducedRule;
      this.firstPageTitle = snapshot.firstPageTitle;
      this.unsupportedBlockTypeCounts = snapshot.unsupportedBlockTypeCounts;
      this.api.restoreForbiddenBlocks(snapshot.forbiddenBlocks);
      return null;
    }
    this.guessedColumnMapping = undefined;
    this.resolvedDatabasePath = {
      viaPageLinkSelfHeal,
      rowPageWalk: true,
      rowPagesSkipped: this.databaseRowPagesSkipped,
      rowPagesErrored: this.databaseRowPagesErrored,
    };
    decks.push(...rowPageDecks);
    return decks;
  }

  // No column pair yields a front and a back — a Name-only database, say, or a
  // title plus only non-text columns — where the real content lives in toggles
  // inside each row's page. Walk those pages the way Auto Sync does
  // (walkNotionDatabaseForFlashcards): a database row is a Notion page, so the
  // existing page path turns its toggles into cards. Each row becomes a sub-deck
  // under the database deck, in database order. The dataset is sliced by plan
  // (free: FREE_DATABASE_ROW_PAGES, paid: PAID_DATABASE_ROW_PAGES) and the walk
  // stops once it has spent its Notion-fetch budget (counted at the API layer,
  // checked between rows and inside the per-row toggle/child-page loops), so a
  // toggle-dense database cannot run unbounded; rows left out by the slice or
  // budget are counted in databaseRowPagesSkipped and surfaced on the report.
  // The job heartbeat fires after every row (throwing rows included) so the
  // stale-job reclaim cannot dispatch a second walk mid-run, and a heartbeat that
  // reports the job gone stops the walk. A row page that 404s or fails validation
  // is skipped and counted in databaseRowPagesErrored; three consecutive failures
  // abandon the walk; any other error is rethrown. Each row page's own block
  // fetch still honours this.useAll, and the monthly card limit truncates
  // downstream. The database title claims the download filename first.
  private async findFlashcardsFromDatabaseRowPages(
    rows: unknown[],
    databaseName: string,
    rules: ParserRules
  ): Promise<Deck[]> {
    const rowDecks: Deck[] = [];
    const globalSeenIds = new Set<string>();
    if (!this.firstPageTitle) {
      this.firstPageTitle = databaseName;
    }
    const planCap = this.useAll
      ? PAID_DATABASE_ROW_PAGES
      : FREE_DATABASE_ROW_PAGES;
    const limit = Math.min(rows.length, planCap);
    const budget =
      this.maxRowWalkFetches ??
      (this.useAll
        ? PAID_DATABASE_ROW_WALK_FETCHES
        : FREE_DATABASE_ROW_WALK_FETCHES);
    this.rowWalkFetchCeiling = this.api.notionRequestCount + budget;
    let walked = 0;
    let errored = 0;
    let consecutiveFailures = 0;
    let stop = false;
    try {
      for (let i = 0; i < limit && !stop; i += 1) {
        if (this.rowWalkBudgetSpent()) {
          break;
        }
        const rowId = (rows[i] as { id?: unknown }).id;
        if (typeof rowId !== 'string') {
          continue;
        }
        try {
          await this.findFlashcardsFromPage(
            {
              parentType: 'page',
              topLevelId: rowId,
              rules,
              decks: rowDecks,
              parentName: databaseName,
            },
            globalSeenIds
          );
          walked += 1;
          consecutiveFailures = 0;
        } catch (error) {
          if (!isSkippableRowError(error)) {
            throw error;
          }
          errored += 1;
          consecutiveFailures += 1;
          console.info(
            `[notion] row page ${rowId} missing or invalid, skipping`
          );
          console.error(error);
          if (consecutiveFailures >= MAX_CONSECUTIVE_ROW_FAILURES) {
            stop = true;
          }
        } finally {
          const active = await this.sendHeartbeat();
          if (active === false) {
            stop = true;
          }
        }
      }
    } finally {
      this.rowWalkFetchCeiling = undefined;
    }
    this.databaseRowPagesErrored = errored;
    this.databaseRowPagesSkipped = Math.max(0, rows.length - walked - errored);
    const withCards = rowDecks.filter((deck) => deck.cards.length > 0).length;
    if (withCards > 0) {
      console.info(
        `[notion] database row-page walk produced ${withCards} sub-deck(s) with cards, ${this.databaseRowPagesSkipped} row(s) over the limit, ${errored} row(s) skipped on error`
      );
    }
    return rowDecks;
  }

  // True once the in-flight row-page walk has spent its fetch budget. Checked
  // between rows and inside the per-row toggle and child-page loops so no new
  // fetch starts once the budget is gone. Inert outside a walk (ceiling unset).
  private rowWalkBudgetSpent(): boolean {
    return (
      this.rowWalkFetchCeiling != null &&
      this.api.notionRequestCount >= this.rowWalkFetchCeiling
    );
  }

  // Fire the job heartbeat without letting a transient DB error there fail the
  // conversion. Returns false only when the heartbeat reports the job is gone
  // (cancelled or reclaimed), so the walk can stop; undefined otherwise.
  private async sendHeartbeat(): Promise<boolean | undefined> {
    if (!this.heartbeat) {
      return undefined;
    }
    try {
      const result = await this.heartbeat();
      return result === false ? false : undefined;
    } catch (error) {
      console.error('[notion] job heartbeat failed', error);
      return undefined;
    }
  }

  async findFlashcardsFromPage(
    locator: Finder,
    globalSeenIds?: Set<string>
  ): Promise<Deck[]> {
    const { topLevelId, rules, parentName } = locator;
    if (!globalSeenIds) globalSeenIds = new Set<string>();

    const parentSettings = this.settings;
    this.settings = await this.resolvePageSettings(topLevelId);
    try {
      return await this.collectDecksFromPage(
        topLevelId,
        rules,
        parentName,
        locator.decks,
        globalSeenIds
      );
    } finally {
      this.settings = parentSettings;
    }
  }

  // A toggleable heading is carded as front/back when nothing card-shaped
  // lives inside it. But when real toggle blocks sit underneath — the
  // "collapsible chapter heading" page shape from #3947 — carding the wrapper
  // swallows the whole subtree into one giant card. Those headings are
  // sections, not cards: replace them with their (recursively expanded)
  // children and keep the heading itself as a plain heading so the tag and
  // hierarchy maps still see the section.
  // A two-column layout is a visual arrangement, not a card type: a column_list
  // holding toggles used to be skipped whole (column_list is not a flashcard
  // type and columns are not recursed into), so every toggle inside a
  // side-by-side layout was dropped from the deck. Flatten each top-level
  // column_list into its columns' card-bearing children, in reading order, so
  // the normal walk finds the cards inside. Anki cards are single-column anyway,
  // so the horizontal split carries no meaning worth preserving. The result
  // feeds only the card-extraction list, never the sub-deck/child-page walks, so
  // child_page and child_database inside a column keep their existing behaviour
  // (not turned into sub-decks) and are dropped here rather than flattened.
  // Callers skip this entirely when the user made column_list a flashcard or
  // deck type — those paths own the column_list block.
  private async expandColumnLists(
    blocks: GetBlockResponse[],
    depth = 0,
    seen: Set<string> = new Set<string>()
  ): Promise<GetBlockResponse[]> {
    const maxDepth = 5;
    if (depth >= maxDepth) {
      return blocks;
    }

    const expanded: GetBlockResponse[] = [];
    for (const block of blocks) {
      if (
        !isFullBlock(block) ||
        !isColumnList(block) ||
        !block.has_children ||
        seen.has(block.id)
      ) {
        expanded.push(block);
        continue;
      }
      seen.add(block.id);
      let content: GetBlockResponse[];
      try {
        content = await this.fetchColumnListContent(block.id);
      } catch (error) {
        if (stopsConversion(error, this.api)) {
          throw error;
        }
        console.info(
          '[column-list] flatten fetch failed, keeping column layout as-is'
        );
        console.error(error);
        expanded.push(block);
        continue;
      }
      const flattened = await this.expandColumnLists(content, depth + 1, seen);
      expanded.push(...flattened);
    }
    return expanded;
  }

  private async fetchColumnListContent(
    columnListId: string
  ): Promise<GetBlockResponse[]> {
    const columns = await getColumns(columnListId, this);
    const content: GetBlockResponse[] = [];
    for (const column of columns) {
      const response = await this.api.getBlocks({
        createdAt: column.created_time,
        lastEditedAt: column.last_edited_time,
        id: column.id,
        all: this.useAll,
        type: column.type,
      });
      this.recordNestedTruncation(response);
      const children = await expandSyncedBlocks(
        response.results,
        this.api,
        this.useAll
      );
      for (const child of children) {
        if (isFullBlock(child) && NON_CARD_DECK_TYPES.has(child.type)) {
          continue;
        }
        content.push(child);
      }
    }
    return content;
  }

  // A toggle nested inside a bulleted/numbered list item or a callout is a card
  // on the upload path but was dropped on the Notion-connected path: the wrapper
  // is not a flashcard type and the walk never recursed into it (#4827).
  // Splice the toggle blocks hoisted out of such a wrapper in right after the
  // wrapper's own position, so the base walk cards them in reading order. The
  // wrapper stays in the list as an inert non-card block; only the toggles
  // become cards, matching how the upload path cards every toggle not nested
  // inside another toggle. A wrapper whose type the user made a flashcard or
  // deck type is left untouched — those paths own the block (card it with the
  // toggle in its back, or turn it into a sub-deck), so hoisting would
  // double-card. Bounded for cost (see the constants above): descends at most
  // `NESTED_TOGGLE_MAX_DEPTH` levels and spends at most
  // `MAX_NESTED_TOGGLE_WRAPPER_FETCHES` wrapper fetches per conversion. A failed
  // fetch keeps the wrapper as-is; a partial fetch on the free plan records
  // truncation like any page-level fetch.
  private async expandNestedToggles(
    blocks: GetBlockResponse[],
    flashCardTypes: string[],
    nonPageDeckTypes: Set<string>,
    depth = 0,
    seen: Set<string> = new Set<string>()
  ): Promise<GetBlockResponse[]> {
    if (
      !flashCardTypes.includes('toggle') ||
      depth >= NESTED_TOGGLE_MAX_DEPTH
    ) {
      return blocks;
    }

    const expanded: GetBlockResponse[] = [];
    for (const block of blocks) {
      if (
        !isFullBlock(block) ||
        !TOGGLE_CONTAINER_TYPES.has(block.type) ||
        flashCardTypes.includes(block.type) ||
        nonPageDeckTypes.has(block.type) ||
        !block.has_children ||
        seen.has(block.id)
      ) {
        expanded.push(block);
        continue;
      }
      if (
        this.nestedToggleWrapperFetches >= MAX_NESTED_TOGGLE_WRAPPER_FETCHES
      ) {
        if (!this.nestedToggleBudgetLogged) {
          this.nestedToggleBudgetLogged = true;
          console.info(
            `[nested-toggle] wrapper fetch budget of ${MAX_NESTED_TOGGLE_WRAPPER_FETCHES} reached, leaving remaining wrappers unexpanded`
          );
        }
        expanded.push(block);
        continue;
      }
      seen.add(block.id);
      this.nestedToggleWrapperFetches += 1;
      let children: GetBlockResponse[];
      try {
        const response = await this.api.getBlocks({
          createdAt: block.created_time,
          lastEditedAt: block.last_edited_time,
          id: block.id,
          all: this.useAll,
          type: block.type,
        });
        this.recordNestedTruncation(response);
        children = await expandSyncedBlocks(
          response.results,
          this.api,
          this.useAll
        );
      } catch (error) {
        if (stopsConversion(error, this.api)) {
          throw error;
        }
        console.info(
          '[nested-toggle] container fetch failed, keeping block as-is'
        );
        console.error(error);
        expanded.push(block);
        continue;
      }
      const expandedChildren = await this.expandNestedToggles(
        children,
        flashCardTypes,
        nonPageDeckTypes,
        depth + 1,
        seen
      );
      const hoistedToggles = expandedChildren.filter(
        (child) => isFullBlock(child) && child.type === 'toggle'
      );
      expanded.push(block, ...hoistedToggles);
    }
    return expanded;
  }

  private async expandToggleHeadingSections(
    blocks: GetBlockResponse[],
    flashCardTypes: string[],
    depth = 0,
    seen: Set<string> = new Set<string>()
  ): Promise<GetBlockResponse[]> {
    const maxDepth = 5;
    if (!flashCardTypes.includes('toggle') || depth >= maxDepth) {
      return blocks;
    }

    const expanded: GetBlockResponse[] = [];
    for (const block of blocks) {
      if (
        !isFullBlock(block) ||
        !isToggleHeading(block) ||
        !block.has_children ||
        seen.has(block.id)
      ) {
        expanded.push(block);
        continue;
      }
      seen.add(block.id);
      let children: GetBlockResponse[];
      try {
        const response = await this.api.getBlocks({
          createdAt: block.created_time,
          lastEditedAt: block.last_edited_time,
          id: block.id,
          all: this.useAll,
          type: block.type,
        });
        this.recordNestedTruncation(response);
        children = await expandSyncedBlocks(
          response.results,
          this.api,
          this.useAll
        );
      } catch (error) {
        if (stopsConversion(error, this.api)) {
          throw error;
        }
        console.info(
          '[toggle-heading] section fetch failed, keeping heading as card'
        );
        console.error(error);
        expanded.push(block);
        continue;
      }
      const expandedChildren = await this.expandToggleHeadingSections(
        children,
        flashCardTypes,
        depth + 1,
        seen
      );
      const containsToggles = expandedChildren.some(
        (child) => isFullBlock(child) && child.type === 'toggle'
      );
      if (containsToggles) {
        expanded.push(asPlainHeading(block), ...expandedChildren);
      } else {
        expanded.push(block);
      }
    }
    return expanded;
  }

  private async collectDecksFromPage(
    topLevelId: string,
    rules: ParserRules,
    parentName: string,
    initialDecks: Deck[],
    globalSeenIds: Set<string>
  ): Promise<Deck[]> {
    let decks = initialDecks;

    const page = await this.api.getPage(topLevelId);
    const createdAt = (page as PageObjectResponse).created_time;
    const lastEditedAt = (page as PageObjectResponse).last_edited_time;
    const tags = await this.api.getTopLevelTags(
      topLevelId,
      rules,
      createdAt,
      lastEditedAt
    );
    const response = await this.api.getBlocks({
      createdAt,
      lastEditedAt,
      id: topLevelId,
      all: this.useAll,
      type: 'page',
    });
    this.recordTruncation(response, rules);
    const topLevelBlocks = await expandSyncedBlocks(
      response.results,
      this.api,
      this.useAll
    );
    this.pageBlockCount = (this.pageBlockCount ?? 0) + topLevelBlocks.length;
    const flashCardTypes = rules.flaschardTypeNames();
    // Non-page deck types only split into their own decks when the whole page is
    // walked (`useAll`, i.e. a paid plan). On the free plan the deck-building loop
    // below never runs, so excluding these blocks from carding would silently drop
    // them. Keep the set empty on the free plan so a free conversion cards exactly
    // what it would with no deck rule, while the paid split stays gated. (#4832)
    const nonPageDeckTypes = this.useAll
      ? activeNonPageDeckTypes(rules)
      : new Set<string>();
    // A toggle nested in a list item or callout is hoisted into `blocks` in its
    // document position (`expandNestedToggles`), so it is carded in reading
    // order by the base walk and sees the heading tag/hierarchy maps like any
    // top-level toggle. Runs before column flattening, so a wrapper still inside
    // an un-flattened column_list here is not reached (a documented limitation).
    const blocks = await this.expandNestedToggles(
      await this.expandToggleHeadingSections(topLevelBlocks, flashCardTypes),
      flashCardTypes,
      nonPageDeckTypes
    );
    // `cardSource` flattens top-level column layouts so toggles nested in a
    // two-column layout become cards. It is kept separate from `blocks`: the
    // heading tag/breadcrumb maps and the sub-deck / child-page walks run over
    // `blocks`, so a column's own headings never retag cards outside it and a
    // child page inside a column is not turned into a sub-deck. Skipped when the
    // user made column_list a flashcard type, or — only on a paid plan, via
    // `nonPageDeckTypes` — a deck type: those paths own the block. On the free
    // plan `nonPageDeckTypes` is empty, so the flattening still runs and toggles
    // inside columns are carded instead of dropped (#4832).
    const cardSource =
      rules.useColums() || nonPageDeckTypes.has('column_list')
        ? blocks
        : await this.expandColumnLists(blocks);

    const title = await this.api.getPageTitle(page, this.settings);
    if (!this.firstPageTitle) {
      this.firstPageTitle = title;
    }

    const currentDeckName = toText(getDeckName(parentName, title));
    const notionBaseLink =
      this.settings.addNotionLink && page != null && isFullPage(page)
        ? page.url
        : undefined;

    // Depth-first traversal: process current page, then children
    if (rules.permitsDeckAsPage() && page) {
      const classifyRules = { flashcardTypes: flashCardTypes };
      const isCardBlock = (b: GetBlockResponse): boolean => {
        if (!isFullBlock(b)) {
          return false;
        }
        if (nonPageDeckTypes.has(b.type)) {
          return false;
        }
        return (
          classifyBlock(
            { type: b.type, hasToggleableHeading: isToggleHeading(b) },
            classifyRules
          ) === 'card'
        );
      };
      // Base cards are exactly what the un-flattened walk produces — the same
      // card blocks and the same rescue input main uses — so the rescue decision
      // (empty-deck vs degenerate) and its induction see only `blocks`, never the
      // column-derived cards. Column cards are produced separately and appended,
      // so a toggle inside a column can never suppress a rescue the headings on
      // the page would otherwise earn.
      const baseCardBlocks = blocks.filter(isCardBlock);
      const baseCardIds = new Set<string>(baseCardBlocks.map((b) => b.id));
      const columnCardBlocks = cardSource
        .filter(isCardBlock)
        .filter((b) => !baseCardIds.has(b.id));
      const headingTagMap =
        rules.TAGS === 'heading'
          ? buildHeadingTagMap(blocks, isCardBlock)
          : new Map<string, string>();
      const headingContextMap =
        this.settings.template === 'hierarchy'
          ? buildHeadingContextMap(blocks, isCardBlock)
          : new Map<string, HeadingContext>();
      this.settings.parentBlockId = page.id;

      const dropAlreadySeen = (list: Note[]): Note[] =>
        list.filter((card) => {
          if (
            typeof card.notionId === 'string' &&
            globalSeenIds.has(card.notionId)
          ) {
            return false;
          }
          if (typeof card.notionId === 'string') {
            globalSeenIds.add(card.notionId);
          }
          return true;
        });
      let cards = dropAlreadySeen(
        await this.getFlashcards(
          rules,
          baseCardBlocks,
          tags,
          notionBaseLink,
          headingTagMap,
          headingContextMap
        )
      );
      const rescue = this.rescueEmptyCards(cards, blocks);
      cards = rescue.cards;
      if (columnCardBlocks.length > 0) {
        const columnCards = dropAlreadySeen(
          await this.getFlashcards(
            rules,
            columnCardBlocks,
            tags,
            notionBaseLink,
            headingTagMap,
            headingContextMap
          )
        );
        cards = cards.concat(columnCards);
      }
      const deck = new Deck(
        currentDeckName,
        Deck.CleanCards(cards),
        undefined,
        buildDeckStyle(this.settings),
        get16DigitRandomId(),
        this.settings
      );
      decks.push(deck);
      this.deferChosenRescue(deck, rescue.chosen);
    }

    // Traverse child_page blocks in strict order
    for (const block of blocks) {
      if (this.rowWalkBudgetSpent()) {
        break;
      }
      if (isFullBlock(block) && block.type === CHILD_PAGES_WALKED_IN_ORDER) {
        const subPage = await this.api.getPage(block.id);
        if (subPage) {
          decks = await this.findFlashcardsFromPage(
            {
              parentType: block.type,
              topLevelId: block.id,
              rules,
              decks,
              parentName: currentDeckName,
            },
            globalSeenIds
          );
        }
      }
    }

    if (this.useAll) {
      const childPagesCardedInOrder =
        rules.permitsDeckAsPage() && nonPageDeckTypes.size === 0;
      const subDecks = blocks.filter((b) => {
        if ('type' in b) {
          if (
            childPagesCardedInOrder &&
            b.type === CHILD_PAGES_WALKED_IN_ORDER
          ) {
            return false;
          }
          return rules.SUB_DECKS.includes(b.type);
        }
      });
      for (const sd of subDecks) {
        if (isFullBlock(sd)) {
          if (
            sd.type === 'child_database' &&
            rules.SUB_DECKS.includes('child_database')
          ) {
            const dbDecks = await this.handleChildDatabase(sd, rules);
            decks.push(...dbDecks);
            continue;
          }

          decks.push(
            await this.buildDeckFromBlockChildren(
              sd,
              rules,
              tags,
              flashCardTypes,
              globalSeenIds,
              notionBaseLink
            )
          );
          continue;
        }
        const subPage = await this.api.getPage(sd.id);
        if (subPage && isFullBlock(sd)) {
          decks = await this.findFlashcardsFromPage(
            {
              parentType: sd.type,
              topLevelId: sd.id,
              rules,
              decks,
              parentName: currentDeckName,
            },
            globalSeenIds
          );
        }
      }

      const nonPageDeckBlocks = blocks.filter(
        (b): b is BlockObjectResponse =>
          isFullBlock(b) && nonPageDeckTypes.has(b.type)
      );
      for (const deckBlock of nonPageDeckBlocks) {
        decks.push(
          await this.buildDeckFromBlockChildren(
            deckBlock,
            rules,
            tags,
            flashCardTypes,
            globalSeenIds,
            notionBaseLink
          )
        );
      }
    }
    return decks;
  }

  private accountForRescuedCards(cards: Note[]): void {
    this.cardCount += cards.length;
    this.emptyBackCount += countEmptyBacks(
      cards,
      (c) => c.back,
      (c) => c.name
    );
  }

  // Which candidates the rescue may offer. clozeFromToggleContent assumes a
  // toggle front, so no structural or text-pattern candidate is coherent with
  // it — skip induction entirely and fail honest. In the hierarchy template
  // headings are consumed as breadcrumb context, so the heading candidate is
  // invalid while it is on.
  private rescueCandidateRules(): InducedRule[] {
    // isCherry restricts the deck to cherry-marked blocks; getFlashcards has
    // already applied that filter, so inducing a whole-page deck here would
    // override the user's explicit selection. Skip induction and fail honest,
    // same as clozeFromToggleContent (which assumes a toggle front).
    if (this.settings.clozeFromToggleContent || this.settings.isCherry) {
      return [];
    }
    const rules = [...NOTION_CANDIDATE_RULES];
    if (this.settings.template === 'hierarchy') {
      return rules.filter((rule) => rule !== 'heading');
    }
    return rules;
  }

  // Re-derives the card boundary from the document's own structure over the
  // blocks already in memory — zero extra Notion requests. Each candidate is
  // scored; the best that clears the quality floor ships, ties broken most
  // conservative first. Nothing above the floor means we fail honest.
  private induceRescueDeck(
    blocks: GetBlockResponse[]
  ): Note[] | Omit<ChosenRescue, 'original'> | null {
    const rules = this.rescueCandidateRules();
    if (rules.length === 0) {
      return null;
    }
    const { winner, best, candidates } = runInduction(
      rules,
      (rule) =>
        induceNotesFromBlocks(
          blocks,
          rule,
          this.settings,
          nonCollectingTagRegistry()
        ),
      blocksPlainTextLength(blocks)
    );
    if (winner == null) {
      if (best != null) {
        this.recordInducedRule({
          rule: best.rule,
          outcome: 'rescue_rejected',
          score: best.score,
        });
      }
      const chosen = this.induceChosenRule(blocks, rules);
      if (chosen != null) {
        return chosen;
      }
      this.offerRescue(blocks, candidates);
      return null;
    }
    this.recordInducedRule({
      rule: winner.rule,
      outcome: 'rescue_shipped',
      score: winner.score,
    });
    return winner.cards;
  }

  // The person picked a structure on the failed job after seeing its sample,
  // so the quality floor steps aside, as it does for uploads. Only reached
  // once no candidate cleared the floor, and held back until the whole
  // conversion turns out empty, so a forged rule can never replace a deck the
  // page makes on its own. Database row walks never offer one.
  private induceChosenRule(
    blocks: GetBlockResponse[],
    rules: InducedRule[]
  ): Omit<ChosenRescue, 'original'> | null {
    const rule = this.chosenRescueRule;
    if (
      rule == null ||
      this.resolvedDatabasePath != null ||
      ![...rules, ...OFFER_ONLY_RULES].includes(rule)
    ) {
      return null;
    }
    const cards = this.offerableCards(blocks, rule);
    if (cards.length === 0) {
      return null;
    }
    return {
      rule,
      cards,
      score: scoreCandidateDeck(cards, blocksPlainTextLength(blocks)),
    };
  }

  private offerRescue(
    blocks: GetBlockResponse[],
    candidates: RescueCandidate[]
  ): void {
    if (this.resolvedDatabasePath != null) {
      return;
    }
    const offerFor = (rule: InducedRule): RescueCandidate => {
      const cards = this.offerableCards(blocks, rule);
      return {
        rule,
        cards: cards.length,
        sample: toRescueSample(cards, toSampleText),
      };
    };
    this.offeredStructures = mergeRescueCandidates([
      this.offeredStructures,
      candidates.map(({ rule }) => offerFor(rule)),
    ]);
    this.offeredOnly = mergeRescueCandidates([
      this.offeredOnly,
      OFFER_ONLY_RULES.map(offerFor),
    ]);
  }

  // The cards a picked rule would build, cleaned the way the deck is, so the
  // count on the offer is the count the pick delivers.
  private offerableCards(
    blocks: GetBlockResponse[],
    rule: InducedRule
  ): Note[] {
    return Deck.CleanCards(
      induceNotesFromBlocks(
        blocks,
        rule,
        this.settings,
        nonCollectingTagRegistry()
      )
    );
  }

  private recordInducedRule(next: InducedRescue): void {
    this.inducedRule = mergeInducedRescue(this.inducedRule, next);
  }

  private discountCards(cards: Note[]): void {
    this.cardCount -= cards.length;
    this.emptyBackCount -= this.countAnswerlessCards(cards);
    this.unsharedEmptyBackCount -= this.countUnsharedAnswerlessCards(cards);
    this.backFetchFailedCount -= this.countBackFetchFailures(cards);
  }

  // Cards that Deck.CleanCards will strip — a toggle with an empty body, say —
  // still make the walk look productive, so the deck ships empty with the
  // rescue never attempted. Measure what survives cleaning instead, and induce
  // candidate decks over the blocks already in memory so no Notion request is
  // added.
  private rescueEmptyCards(
    cards: Note[],
    blocks: GetBlockResponse[]
  ): EmptyCardsRescue {
    if (Deck.hasUsableCards(cards)) {
      return { cards: this.rescueDegenerateYield(cards, blocks), chosen: null };
    }
    const rescued = this.induceRescueDeck(blocks);
    if (rescued == null) {
      return { cards, chosen: null };
    }
    if (Array.isArray(rescued)) {
      this.discountCards(cards);
      this.accountForRescuedCards(rescued);
      return { cards: rescued, chosen: null };
    }
    return { cards, chosen: { ...rescued, original: cards } };
  }

  // The silent twin of the empty deck: a walk that produces one or two cards
  // whose backs hold the whole page ships as "success" while the substance never
  // becomes reviewable cards. Runs the same block-level candidate loop as the
  // empty rescue, but the winner must beat the score of the giant card it
  // replaces, not just clear the floor. Losing records rescue_rejected and keeps
  // the original cards; winning replaces them and records rescue_shipped, so the
  // Downloads notice fires on both delivery transports.
  //
  // The mean-chars trigger sits at 1000 from a prod Notion-path sweep: the
  // degenerate cluster (pages that shipped <=2 cards from a large body) had a
  // mean of ~1509 chars/card, while legitimate small decks sat at <=622 and a
  // healthy deck runs ~230. Image-only backs strip to ~0 visible chars and so
  // self-exclude. MCQ and input cards are user-authored quiz structure and are
  // never re-induced.
  private rescueDegenerateYield(
    cards: Note[],
    blocks: GetBlockResponse[]
  ): Note[] {
    const DEGENERATE_MIN_MEAN_CARD_CHARS = 1000;
    const cleaned = Deck.CleanCards([...cards]);
    if (cleaned.length < 1 || cleaned.length > 2) {
      return cards;
    }
    if (
      cleaned.every((card) => card.isValidMCQNote() || card.isValidInputNote())
    ) {
      return cards;
    }
    const docChars = blocksPlainTextLength(blocks);
    const existingScore = scoreCandidateDeck(cleaned, docChars);
    if (
      existingScore.cardChars / cleaned.length <
      DEGENERATE_MIN_MEAN_CARD_CHARS
    ) {
      return cards;
    }
    const { winner, best } = runInduction(
      this.rescueCandidateRules(),
      (rule) =>
        induceNotesFromBlocks(
          blocks,
          rule,
          this.settings,
          nonCollectingTagRegistry()
        ),
      docChars
    );
    if (winner == null || winner.score.score <= existingScore.score) {
      const judged = winner ?? best;
      if (judged != null) {
        this.recordInducedRule({
          rule: judged.rule,
          outcome: 'rescue_rejected',
          score: judged.score,
        });
      }
      return cards;
    }
    this.recordInducedRule({
      rule: winner.rule,
      outcome: 'rescue_shipped',
      score: winner.score,
    });
    this.discountCards(cards);
    this.accountForRescuedCards(winner.cards);
    return winner.cards;
  }

  private async buildDeckFromBlockChildren(
    block: BlockObjectResponse,
    rules: ParserRules,
    tags: string[],
    flashCardTypes: string[],
    globalSeenIds: Set<string>,
    notionBaseLink: string | undefined
  ): Promise<Deck> {
    const res = await this.api.getBlocks({
      createdAt: block.created_time,
      lastEditedAt: block.last_edited_time,
      id: block.id,
      all: this.useAll,
      type: block.type,
    });
    this.recordNestedTruncation(res);
    const childBlocks = await expandSyncedBlocks(
      res.results,
      this.api,
      this.useAll
    );
    const toggleHeadingsEnabled = flashCardTypes.includes('toggle');
    const isChildCardBlock = (b: GetBlockResponse): boolean => {
      if (!isFullBlock(b)) return false;
      if (flashCardTypes.includes(b.type)) return true;
      return toggleHeadingsEnabled && isToggleHeading(b);
    };
    const cardBlocks = childBlocks.filter(isChildCardBlock);
    const childHeadingTagMap =
      rules.TAGS === 'heading'
        ? buildHeadingTagMap(childBlocks, isChildCardBlock)
        : new Map<string, string>();
    const childHeadingContextMap =
      this.settings.template === 'hierarchy'
        ? buildHeadingContextMap(childBlocks, isChildCardBlock)
        : new Map<string, HeadingContext>();

    this.settings.parentBlockId = block.id;
    const deckNotionLink =
      block.type === 'child_page' && notionBaseLink != null
        ? `https://www.notion.so/${block.id.replaceAll('-', '')}`
        : notionBaseLink;
    let cards = await this.getFlashcards(
      rules,
      cardBlocks,
      tags,
      deckNotionLink,
      childHeadingTagMap,
      childHeadingContextMap
    );
    cards = cards.filter((card) => {
      if (
        typeof card.notionId === 'string' &&
        globalSeenIds.has(card.notionId)
      ) {
        return false;
      }
      if (typeof card.notionId === 'string') globalSeenIds.add(card.notionId);
      return true;
    });
    const rescue = this.rescueEmptyCards(cards, childBlocks);

    const deck = new Deck(
      getDeckName(
        this.settings.deckName || this.firstPageTitle || '',
        this.applyDeckNameNumbering(getSubDeckName(block))
      ),
      Deck.CleanCards(rescue.cards),
      undefined,
      buildDeckStyle(this.settings),
      get16DigitRandomId(),
      this.settings
    );
    this.deferChosenRescue(deck, rescue.chosen);
    return deck;
  }

  private recordTruncation(
    response: ListBlockChildrenResponse,
    rules: ParserRules
  ): void {
    if (!isTruncatedBlockFetch(this.useAll, response)) {
      return;
    }
    this.truncation = {
      blocksConverted:
        (this.truncation?.blocksConverted ?? 0) + response.results.length,
      subDeckRulesSkipped:
        this.truncation?.subDeckRulesSkipped === true ||
        hasRuleBasedSubDecks(rules),
    };
  }

  // A toggle body, table, column, section, or sub-deck can itself run past the
  // free window even when the page's own block list fit. That content is lost
  // the same way, so flag the partial signal here. blocksConverted stays the
  // count of page-level blocks (recordTruncation owns it) — a nested fetch only
  // marks that the conversion stopped short, it never inflates the page count.
  private recordNestedTruncation(response: ListBlockChildrenResponse): void {
    if (!isTruncatedBlockFetch(this.useAll, response)) {
      return;
    }
    this.truncation ??= { blocksConverted: 0, subDeckRulesSkipped: false };
  }

  private async handleChildDatabase(
    sd: BlockObjectResponse,
    rules: ParserRules
  ): Promise<Deck[]> {
    const dbResult = await this.api.queryDatabase(sd.id, true);
    const database = await this.api.getDatabase(sd.id);
    const dbName = await this.api.getDatabaseTitle(database, this.settings);
    let dbDecks: Deck[] = [];

    for (const entry of dbResult.results) {
      const entryDecks = await this.findFlashcardsFromPage({
        parentType: 'database',
        topLevelId: entry.id,
        rules,
        decks: [],
        parentName: dbName,
      });
      dbDecks.push(...entryDecks);
    }
    return dbDecks;
  }
}

export default BlockHandler;
