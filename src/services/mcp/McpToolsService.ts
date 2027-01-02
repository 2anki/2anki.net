import express from 'express';
import { track } from '../events/track';
import { randomUUID } from 'node:crypto';
import imageSize from 'image-size';

import { JobWithDownloadKey } from '../../data_layer/JobRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import ApkgPreviewService from '../ApkgPreviewService/ApkgPreviewService';
import DownloadService from '../DownloadService';
import StorageHandler from '../../lib/storage/StorageHandler';
import instrumentedAxios from '../observability/instrumentedAxios';
import { withDeadline } from '../NotionService/blocks/media/BlockBookmark/hooks/withDeadline';
import { getSafeFilename } from '../../lib/getSafeFilename';
import getDeckFilename from '../../lib/anki/getDeckFilename';
import { isTypableAnswer } from '../../lib/parser/isTypableAnswer';
import {
  cardAllowanceFor,
  MONTHLY_CARD_LIMIT,
  MonthlyCardReservation,
  MonthlyLimitError,
} from '../../usecases/users/CheckMonthlyCardLimitUseCase';
import { startOfNextMonthUtc } from '../../lib/User/startOfMonthUtc';
import { DeckPersistence } from './McpDeckPersistence';
import { McpCard, serializeCardsToMarkdown } from './serializeCardsToMarkdown';
import {
  firstCardsInDeckOrder,
  groupCardsBySubdeck,
  hasSubdecks,
  type SubdeckGroup,
} from './composeSubdecks';
import { exportSubdeckApkg, refuseUnreadableCards } from './buildSubdeckDecks';
import { subdeckCardListFile } from './subdeckCardList';
import { MAX_CREATE_DECK_CARDS } from './createDeckCardLimit';
import {
  McpConvertOptions,
  McpCreateDeckOptions,
  mcpOptionsToCardSettings,
} from './mcpOptionsToCardSettings';
import {
  AppliedOptions,
  IgnoredOption,
  buildAppliedOptions,
  hasClozeMarkup,
} from './buildAppliedOptions';
import type { ParsedApkg } from '../ApkgPreviewService/ApkgPreviewService';
import type { RenderedCard } from '../ApkgPreviewService/types';
import { cardTags, deckFacts } from './deckViewerFields';
import { detectFileMime } from '../../lib/detectFileMime';
import { isCSVFile } from '../../lib/storage/checks';
import { mcpBaseUrl } from './mcpBaseUrl';
import { isPaying } from '../../lib/isPaying';
import { consentedChatProviderOf } from '../../lib/claude/providers/chatConsent';
import { errorName } from '../../lib/log/errorName';
import type { VisionMediaType } from '../../lib/claude/countVisionTokens';
import {
  PHOTO_ATTEMPTS_LIMITED_CODE,
  PhotoToFlashcardsUseCase,
  THROWAWAY_EMAIL_PHOTO_CODE,
  type GeneratedFlashcard,
  type PhotoDensity,
  type PhotoMode,
} from '../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { hasVisibleContent } from '../../lib/parser/hasVisibleContent';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
import {
  CONVERSION_OUT_OF_MEMORY_REASON,
  HTML_NESTED_TOO_DEEPLY_REASON,
} from '../../usecases/jobs/jobFailureReason';
import {
  connectorArmFor,
  connectorArmForOwner,
  type ConnectorLimitKind,
} from '../../lib/mcp/connectorLink';
import {
  CONNECTOR_CLAIM_PARAM,
  createConnectorClaim,
} from '../../lib/mcp/connectorClaim';
import { DECK_CARD_CAP_HEADER } from '../../lib/User/monthlyLimitRefusal';
import {
  allowanceUsedNotice,
  cardsSavedSummary,
  DECK_CAP_WAY_OUT,
  deckCapReason,
  freeCardTerms,
  type FreeCardTerms,
  handoffRefusal,
  heldHandoff,
  onThrowawayTerms,
  UNKNOWN_FREE_TERMS,
  partialHandoff,
  type LimitHandoffFields,
} from './limitHandoff';

const APKG_KEY_PATTERN = /\.apkg$/i;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_URL_BYTES = 100 * 1024 * 1024;
export const MCP_URL_FETCH_DEADLINE_MS = 120_000;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PREVIEW_CARD_LIMIT = 20;
// A typed answer is a few words; a back past this is read as not typable
// without parsing it, so 500 cards do not each cost a full page read.
const MAX_TYPABLE_BACK_CHARS = 1000;
const DEFAULT_DECK_NAME = 'MCP deck';
const DATA_URL_PREFIX = /^data:[^,]*,/;
const NO_CARDS_FOUND_MESSAGE =
  'No cards found in this text. If you already have front/back pairs, call create_deck with them — it needs no special formatting. Otherwise mark up the text with one of these structures and call convert_to_deck again: `front :: back` on its own line, `<details><summary>front</summary>back</details>`, or a `## front` heading with the answer on the line below. Full grammar: deck_capabilities → inputFormats.';
const EMPTY_BACK_MESSAGE =
  'Some cards have an empty back. Every card needs both a front and a back.';
const GENERIC_CONVERT_ERROR = 'Could not convert this input.';
const NO_DECKS_YET_NOTE =
  "No decks made with 2anki yet. These tools cannot read or change the decks in the user's Anki app. create_deck makes one from cards written in the conversation; convert_to_deck makes one from pasted notes, a shared file or a link; photo_to_deck reads cards from a photo of notes for create_deck to build into a deck. The decks are .apkg files that import into Anki.";
const MONTHLY_LIMIT_CODE = 'monthly_limit';
export const MONTHLY_PHOTO_LIMIT_CODE = 'monthly_photo_limit';
const HELD_FOR_PLAN_CODE = 'held_for_plan';
const CARD_LIMIT_REDIRECT_PREFIX = '/limit?kind=card_count';
// Directory review rules allow a link to an informational plans page, never a
// page that starts a checkout. /pricing lists the plans and starts nothing on
// its own; the ref tags arrivals from a connector.
const PLANS_URL = 'https://2anki.net/pricing/?ref=mcp';

function connectorPlansUrl(
  owner: string,
  kind: ConnectorLimitKind,
  heldUntil: Date | null
): string {
  const arm = connectorArmFor(ownerToUserId(owner));
  const held = heldUntil == null ? '' : `&held_until=${isoDate(heldUntil)}`;
  const claim = createConnectorClaim(Number(owner));
  const fragment = claim == null ? '' : `#${CONNECTOR_CLAIM_PARAM}=${claim}`;
  return `${PLANS_URL}&k=${kind}&a=${arm}${held}${fragment}`;
}

// The free card counter resets on the first day of each calendar month (UTC).
function nextMonthlyReset(now: Date = new Date()): string {
  return startOfNextMonthUtc(now).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// A deck is refused when it would take the month past the limit, which can
// happen with free cards still left, so the message never claims they are all
// used up.
function throwawayResetTail(terms: FreeCardTerms): string {
  return onThrowawayTerms(terms)
    ? `, but ${deckCapReason(terms.afterResetCap)}`
    : '';
}

function monthlyLimitMessage(
  heldBack: string,
  plansUrl: string,
  terms: FreeCardTerms
): string {
  if (terms.deckCap != null) {
    return `This deck wasn't created, because ${deckCapReason(terms.deckCap)}.${heldBack} ${DECK_CAP_WAY_OUT} Plan details: ${plansUrl}`;
  }
  return `This deck would go over the free plan's ${MONTHLY_CARD_LIMIT} cards for this month, so it wasn't created.${heldBack} The count resets on ${nextMonthlyReset()}${throwawayResetTail(terms)}. Plan details: ${plansUrl}`;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function deckCardCapOf(res: {
  get(name: string): string | undefined;
}): number | null {
  const cap = Number(res.get(DECK_CARD_CAP_HEADER));
  return Number.isInteger(cap) && cap > 0 ? cap : null;
}

function heldUntilFromHeaders(res: {
  get(name: string): string | undefined;
}): Date | null {
  const raw = res.get('X-Held-Until');
  if (
    res.get('X-Held-For-Plan') !== '1' ||
    raw == null ||
    !ISO_DATE.test(raw)
  ) {
    return null;
  }
  const date = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isFreePhotoQuotaError(
  error: unknown
): error is Error & { used: number; limit: number } {
  const candidate = error as {
    status?: unknown;
    used?: unknown;
    limit?: unknown;
  };
  return (
    error instanceof Error &&
    candidate.status === 429 &&
    typeof candidate.used === 'number' &&
    typeof candidate.limit === 'number'
  );
}

export class PhotoLimitReachedError extends Error {
  readonly status = 429;

  constructor(
    owner: string,
    readonly used: number,
    readonly limit: number
  ) {
    super(
      `You've used all ${limit} free photos for this month. The count resets on ${nextMonthlyReset()}. Plan details: ${connectorPlansUrl(owner, 'photo', null)}`
    );
    this.name = 'PhotoLimitReachedError';
  }
}

class UnreadPhotosLimitReachedError extends PhotoLimitReachedError {
  constructor(owner: string, used: number, limit: number) {
    super(owner, used, limit);
    this.message = `You've used this month's ${limit} free tries on photos we couldn't read. The count resets on ${nextMonthlyReset()}. Plan details: ${connectorPlansUrl(owner, 'photo', null)}`;
  }
}

function photoLimitReached(
  owner: string,
  code: unknown,
  used: number,
  limit: number
): PhotoLimitReachedError {
  if (code === PHOTO_ATTEMPTS_LIMITED_CODE) {
    return new UnreadPhotosLimitReachedError(owner, used, limit);
  }
  return new PhotoLimitReachedError(owner, used, limit);
}

function isThrowawayEmailPhotoError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === THROWAWAY_EMAIL_PHOTO_CODE
  );
}

export class ThrowawayEmailPhotoError extends Error {
  readonly status = 429;

  constructor(owner: string, reason: string) {
    super(`${reason} Plan details: ${connectorPlansUrl(owner, 'photo', null)}`);
    this.name = 'ThrowawayEmailPhotoError';
  }
}

// MCP owners are the OAuth user id as a string; anything else has no user row.
function ownerToUserId(owner: string): number | null {
  const id = Number(owner);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function leftOutSentence(count: number): string {
  const lines = count === 1 ? '1 line' : `${count} lines`;
  const verb = count === 1 ? 'was' : 'were';
  return ` ${lines} past the free limit had no answer, so ${count === 1 ? 'it' : 'they'} ${verb} left out. Give each question an answer in the file to turn it into a card.`;
}

function heldBackSentence(count: number): string {
  if (count === 1) return ' 1 card was held back.';
  return ` ${count} cards were held back.`;
}

function longDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const SHARE_PLANS_LINK =
  'Share the plans link with the user exactly as written, on its own line.';

function plansLines(plansUrl: string): string[] {
  return ['Plans on 2anki.net:', plansUrl, SHARE_PLANS_LINK];
}

function isTestArm(owner: string): boolean {
  return connectorArmForOwner(owner) === 'b';
}

function heldPlanStep(
  plansUrl: string,
  cardsHeldBack: number,
  cardsDelivered: number,
  heldUntil: Date | null
): McpNextStep {
  return {
    plans_url: plansUrl,
    upgrade_url: plansUrl,
    cards_held_back: cardsHeldBack,
    cards_delivered: cardsDelivered,
    ...(heldUntil == null ? {} : { held_until: isoDate(heldUntil) }),
  };
}

// The deck name comes from a document title, a filename or a URL, so it only
// appears in structured fields and inside the untrusted-data wrapper, never in
// the plan lines outside it. It is kept to one short plain line regardless.
const MAX_NOTICE_DECK_NAME = 120;

function noticeDeckName(name: string): string {
  const plain = name
    .replace(/\.apkg$/i, '')
    .replace(/[\r\n\t"<>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NOTICE_DECK_NAME)
    .trim();
  return plain.length > 0 ? plain : DEFAULT_DECK_NAME;
}

function partialDeliveryLines(
  delivered: number,
  heldBack: number,
  heldUntil: Date | null,
  terms: FreeCardTerms
): string[] {
  const { deckCap } = terms;
  const total = delivered + heldBack;
  const reason =
    deckCap == null
      ? `which is what was left of this month's ${MONTHLY_CARD_LIMIT} free cards`
      : `because ${deckCapReason(deckCap)}`;
  const first =
    delivered === 1
      ? `This deck has the first card of ${total}, ${reason}.`
      : `This deck has the first ${delivered} of ${total} cards, ${reason}.`;
  const others =
    heldBack === 1 ? 'The other card' : `The other ${heldBack} cards`;
  return [
    first,
    heldUntil == null
      ? `${others} could not be saved this time. With any plan, convert this again for the full ${total}-card deck.`
      : savedOthersLine(others, heldBack, total, heldUntil),
    deckCap == null
      ? `The free count resets on ${nextMonthlyReset()}${throwawayResetTail(terms)}.`
      : DECK_CAP_WAY_OUT,
  ];
}

function savedOthersLine(
  others: string,
  heldBack: number,
  total: number,
  heldUntil: Date
): string {
  const verb = heldBack === 1 ? 'is' : 'are';
  const pronoun = heldBack === 1 ? 'it' : 'them';
  return `${others} ${verb} saved on your 2anki account until ${longDate(heldUntil)}. Any plan unlocks ${pronoun}, and the full ${total}-card deck then appears in My decks on 2anki.net.`;
}

function heldForPlanLines(
  cardCount: number,
  heldUntil: Date,
  terms: FreeCardTerms
): string[] {
  const { deckCap } = terms;
  const cards = cardCount === 1 ? '1 card' : `${cardCount} cards`;
  const saved = `Your deck has ${cards} and is saved on your 2anki account until ${longDate(heldUntil)}.`;
  const plan =
    'Any plan unlocks the full deck, and it then appears in My decks on 2anki.net.';
  if (deckCap != null) {
    return [
      `${saved} No deck file was made yet, because ${deckCapReason(deckCap)}.`,
      plan,
      DECK_CAP_WAY_OUT,
    ];
  }
  return [
    `${saved} No deck file was made yet, because this month's ${MONTHLY_CARD_LIMIT} free cards are already used.`,
    plan,
    terms.afterResetCap == null
      ? `The free count resets on ${nextMonthlyReset()}.`
      : `The free count resets on ${nextMonthlyReset()}, when you can make up to ${MONTHLY_CARD_LIMIT} cards again${throwawayResetTail(terms)}.`,
  ];
}

function trackPlanPaywall(
  owner: string,
  limitKind: ConnectorLimitKind,
  props: Record<string, unknown>
) {
  const userId = ownerToUserId(owner);
  track('paywall_shown', {
    userId,
    props: {
      source: 'mcp',
      surface: 'mcp',
      kind: 'card_count',
      limit_kind: limitKind,
      arm: connectorArmFor(userId),
      ...props,
    },
  });
}

function heldForPlanResult(
  owner: string,
  deckName: string,
  cardCount: number,
  heldUntil: Date,
  terms: FreeCardTerms
): ConvertResult {
  trackPlanPaywall(owner, 'held', {
    cards_held_back: cardCount,
    held_for_plan: true,
    cards_delivered: 0,
  });
  const plansUrl = connectorPlansUrl(owner, 'held', heldUntil);
  const held = { kind: 'held', code: HELD_FOR_PLAN_CODE } as const;
  if (isTestArm(owner)) {
    const handoff = heldHandoff(plansUrl, cardCount, heldUntil, terms);
    return {
      ...held,
      deckName: noticeDeckName(deckName),
      cardCount,
      cards_held_back: cardCount,
      cards_delivered: 0,
      next_step: {
        ...handoff.fields,
        plans_url: plansUrl,
        upgrade_url: plansUrl,
        cards_held_back: cardCount,
        held_until: isoDate(heldUntil),
      },
      summary: cardsSavedSummary(cardCount),
      plan_notice: handoff.notice,
    };
  }
  const next_step = heldPlanStep(plansUrl, cardCount, 0, heldUntil);
  return {
    ...held,
    deckName: noticeDeckName(deckName),
    cardCount,
    cards_held_back: cardCount,
    cards_delivered: 0,
    next_step,
    summary: `Deck saved for a plan. ${cardCount === 1 ? '1 card' : `${cardCount} cards`}.`,
    plan_notice: [
      ...heldForPlanLines(cardCount, heldUntil, terms),
      ...plansLines(next_step.plans_url),
    ].join('\n'),
  };
}

// cardsHeldBack is the number of cards asked for, which the control arm and the
// event report. cardsCounted is what the limit counted: two-way cards count
// twice, so the test arm uses it to say whether the deck fits later.
function monthlyLimitResult(
  owner: string,
  terms: FreeCardTerms,
  cardsHeldBack?: number,
  cardsCounted: number | undefined = cardsHeldBack
): ConvertResult {
  trackPlanPaywall(owner, 'limit', {
    cards_held_back: cardsHeldBack ?? 0,
    held_for_plan: false,
    cards_delivered: 0,
  });
  const plansUrl = connectorPlansUrl(owner, 'limit', null);
  if (isTestArm(owner)) {
    const handoff = handoffRefusal(plansUrl, cardsCounted, terms);
    return {
      kind: 'error',
      code: MONTHLY_LIMIT_CODE,
      message: handoff.notice,
      next_step: {
        ...handoff.fields,
        plans_url: plansUrl,
        upgrade_url: plansUrl,
        ...(cardsCounted != null && cardsCounted > 0
          ? { cards_held_back: cardsCounted }
          : {}),
      },
    };
  }
  const next_step: McpNextStep = {
    plans_url: plansUrl,
    upgrade_url: plansUrl,
  };
  let heldBack = '';
  if (cardsHeldBack != null && cardsHeldBack > 0) {
    next_step.cards_held_back = cardsHeldBack;
    heldBack = heldBackSentence(cardsHeldBack);
  }
  const message = monthlyLimitMessage(heldBack, plansUrl, terms);
  return { kind: 'error', code: MONTHLY_LIMIT_CODE, message, next_step };
}
const OVER_SIZE_MESSAGE =
  'These cards are over the 5 MB limit. Split into smaller decks.';
const NO_CARD_CODES = new Set(['markdown_likely_lossy', 'empty_export']);
const ALLOWED_PHOTO_MEDIA_TYPES: VisionMediaType[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
];

export interface PhotoFileInput {
  download_url: string;
  file_id: string;
  mime_type?: string;
  file_name?: string;
}

export interface PhotoDeckInput {
  image?: string;
  photo?: PhotoFileInput;
  density?: PhotoDensity;
  mode?: PhotoMode;
  includeSourceImage?: boolean;
}

export interface PhotoDeckResult {
  cards: GeneratedFlashcard[];
  count: number;
  summary: string;
}

interface DecodedPhoto {
  imageBase64: string;
  mediaType: VisionMediaType;
  width: number;
  height: number;
}

function isAllowedPhotoMediaType(
  value: string | null
): value is VisionMediaType {
  return (
    value != null && (ALLOWED_PHOTO_MEDIA_TYPES as string[]).includes(value)
  );
}

function decodePhotoInput(image: string): DecodedPhoto {
  const base64 = image.replace(DATA_URL_PREFIX, '').trim();
  if (base64.length === 0) {
    throw new Error(
      'No photo received. Attach a photo in the chat, or send it as a base64 string or data URL.'
    );
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) {
    throw new Error("Couldn't decode the photo. Check the base64 data.");
  }
  return decodePhotoBuffer(buffer, base64);
}

function decodePhotoBuffer(buffer: Buffer, imageBase64: string): DecodedPhoto {
  if (buffer.length > MAX_PHOTO_BYTES) {
    throw new Error('Photo is over the 10 MB limit. Try a smaller image.');
  }

  const mediaType = detectFileMime(buffer);
  if (!isAllowedPhotoMediaType(mediaType)) {
    throw new Error('Unsupported image type. Use PNG, JPEG, WebP, or GIF.');
  }

  const dims = imageSize(buffer);
  if (dims.width == null || dims.height == null) {
    throw new Error("Couldn't read the photo's dimensions.");
  }

  return {
    imageBase64,
    mediaType,
    width: dims.width,
    height: dims.height,
  };
}

function decodeFileNameHeader(raw: string | null): string | null {
  if (raw == null) {
    return null;
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function subdeckSummary(
  title: string,
  cardCount: number,
  deckCount: number
): string {
  const cardLabel = cardCount === 1 ? 'card' : 'cards';
  const deckLabel = deckCount === 1 ? 'subdeck' : 'subdecks';
  return `Deck ready: ${title} — ${cardCount} ${cardLabel} across ${deckCount} ${deckLabel}.`;
}

export interface DeckSummary {
  jobId: string;
  title: string;
  status: string;
  downloadUrl: string | null;
  previewable: boolean;
}

export interface DeckListing {
  decks: DeckSummary[];
  total: number;
  note?: string;
}

export interface DeckListResult {
  listing: DeckListing;
  empty: boolean;
}

export interface SampleCard {
  front: string;
  back: string;
  direction?: 'forward' | 'reverse';
  tags?: string[];
  deck?: string;
}

export interface DeckPreview {
  note?: string;
  cardCount: number;
  deckCount: number;
  decks: { name: string; cardCount: number }[];
  sampleCards: SampleCard[];
  noteCount?: number;
  noteTypes?: string[];
  tts?: true;
  title?: string;
  downloadUrl?: string;
}

type DeckPreviewFields = Pick<
  DeckPreview,
  'deckCount' | 'decks' | 'sampleCards' | 'noteCount' | 'noteTypes' | 'tts'
>;

export type ConvertResult =
  | { kind: 'processing'; jobId: string; summary: string }
  | {
      kind: 'batch';
      deckCount: number;
      decks: { name: string; downloadUrl: string }[];
      summary: string;
    }
  | {
      kind: 'deck';
      jobId?: string;
      cardCount: number | null;
      filename: string | null;
      downloadUrl?: string;
      deckCount?: number;
      decks?: { name: string; cardCount: number }[];
      sampleCards?: SampleCard[];
      noteCount?: number;
      noteTypes?: string[];
      tts?: true;
      applied?: AppliedOptions;
      ignored?: IgnoredOption[];
      summary: string;
      cards_held_back?: number;
      cards_delivered?: number;
      cards_left_out?: number;
      next_step?: McpNextStep;
      plan_notice?: string;
    }
  | {
      kind: 'held';
      code: 'held_for_plan';
      deckName: string;
      cardCount: number;
      cards_held_back: number;
      cards_delivered: number;
      next_step: McpNextStep;
      summary: string;
      plan_notice: string;
    }
  | { kind: 'error'; message: string; code?: string; next_step?: McpNextStep };

// Attached to a monthly-limit result so the assistant can relay the limit and
// where to read about plans in the same turn (#4393). The link is an
// informational page with no checkout. upgrade_url is a deprecated alias of
// plans_url, kept for one release for clients that already read it (#4790).
// held_until is set only when the cards over the limit are saved for a plan.
// The test arm of the limit message adds the handoff fields; cards_held_back,
// held_until, plans_url and upgrade_url stay beside them as aliases for one
// release.
export interface McpNextStep extends Partial<LimitHandoffFields> {
  cards_held_back?: number;
  cards_delivered?: number;
  held_until?: string;
  plans_url: string;
  upgrade_url: string;
}

// Saves a connector source the monthly limit refused outright, so a plan
// bought later releases it. Resolves to the hold's expiry, or null when it
// could not be saved.
export interface ConnectorPlanHolds {
  holdForPlan(
    owner: string,
    file: UploadedFile,
    cardCount: number,
    cardOptions: Record<string, unknown>,
    requestId: string | undefined
  ): Promise<Date | null>;
  hasWaitingHold(owner: string): Promise<boolean>;
  holdPartForPlan(
    owner: string,
    file: UploadedFile,
    cardsDelivered: number,
    cardsHeldBack: number,
    cardOptions: Record<string, unknown>,
    requestId: string | undefined
  ): Promise<Date | null>;
}

// The codes and messages UploadService answers with for the same refusals.
function parseRefusalResult(error: unknown): ConvertResult | null {
  if (isHtmlNestedTooDeeplyError(error)) {
    return {
      kind: 'error',
      code: 'nested_too_deeply',
      message: HTML_NESTED_TOO_DEEPLY_REASON,
    };
  }
  if (isHtmlTooLargeToParseError(error)) {
    return {
      kind: 'error',
      code: 'too_large',
      message: CONVERSION_OUT_OF_MEMORY_REASON,
    };
  }
  return null;
}

export class DeckNotReadyError extends Error {
  constructor() {
    super(
      'This deck is still converting, so there is nothing to preview yet. Try again in a moment.'
    );
    this.name = 'DeckNotReadyError';
  }
}

export class DeckUnavailableError extends Error {
  readonly reason: 'not_an_apkg' | 'no_stored_file';

  constructor(reason: 'not_an_apkg' | 'no_stored_file') {
    super(
      reason === 'not_an_apkg'
        ? 'This conversion did not make an .apkg deck, so there is nothing to preview. Convert your notes to make a deck.'
        : '2anki has no stored .apkg for this deck, so there is nothing to preview. Convert it again to make a new deck.'
    );
    this.name = 'DeckUnavailableError';
    this.reason = reason;
  }
}

const ENDED_WITHOUT_DECK_STATUSES = new Set([
  'failed',
  'interrupted',
  'cancelled',
]);

export class JobEndedWithoutDeckError extends Error {
  readonly reason: string;

  constructor(jobStatus: string) {
    super(
      'This conversion ended without a deck, so there is nothing to preview. Convert it again to make a deck.'
    );
    this.name = 'JobEndedWithoutDeckError';
    this.reason = `job_${jobStatus}`;
  }
}

function hasPreviewableDeck(job: JobWithDownloadKey): boolean {
  return job.download_key != null && APKG_KEY_PATTERN.test(job.download_key);
}

function whyJobHasNoPreview(job: JobWithDownloadKey): Error {
  if (job.type === 'apkg_import') {
    return new DeckUnavailableError('not_an_apkg');
  }
  if (ENDED_WITHOUT_DECK_STATUSES.has(job.status)) {
    return new JobEndedWithoutDeckError(job.status);
  }
  if (job.download_key != null) {
    return new DeckUnavailableError('not_an_apkg');
  }
  if (job.status === 'done') {
    return new DeckUnavailableError('no_stored_file');
  }
  return new DeckNotReadyError();
}

export interface ConvertInput {
  file?: PhotoFileInput;
  url?: string;
  text?: string;
  filename?: string;
  options?: McpConvertOptions;
}

export const NOT_HTTPS_URL_MESSAGE =
  '2anki can only fetch public https links, not a path to a file in the chat. Pass an attached file in the file field, or send its text in the text field with its file name in filename.';

const ATTACHED_FILE_FALLBACK_NAME = 'attachment';

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export interface JobLister {
  getJobsByOwner(owner: string): Promise<JobWithDownloadKey[]>;
}

export type UploadEntrypoint = (
  req: express.Request,
  res: express.Response
) => unknown;

interface UploadedFile {
  originalname: string;
  size: number;
  buffer: Buffer;
}

class CapturingResponse {
  statusCode = 200;
  body: unknown;
  bodyBuffer: Buffer | null = null;
  redirectedTo: string | null = null;
  private readonly headers = new Map<string, string>();
  locals: Record<string, unknown> = {};
  req: express.Request;

  constructor(req: express.Request) {
    this.req = req;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  set(field: string, value?: string): this {
    if (value != null) {
      this.headers.set(field.toLowerCase(), value);
    }
    return this;
  }

  setHeader(field: string, value: string): this {
    return this.set(field, value);
  }

  get(field: string): string | undefined {
    return this.headers.get(field.toLowerCase());
  }

  contentType(_value: string): this {
    return this;
  }

  attachment(_filename?: string): this {
    return this;
  }

  json(payload: unknown): this {
    this.body = payload;
    return this;
  }

  send(payload: unknown): this {
    if (Buffer.isBuffer(payload)) {
      this.bodyBuffer = payload;
    } else {
      this.body = payload;
    }
    return this;
  }

  redirect(target: string): this {
    this.redirectedTo = target;
    return this;
  }
}

export class McpToolsService {
  constructor(
    private readonly jobLister: JobLister,
    private readonly downloadService: DownloadService,
    private readonly previewService: ApkgPreviewService,
    private readonly uploadEntry: UploadEntrypoint,
    private readonly storage: StorageHandler,
    private readonly deckPersistence: DeckPersistence,
    private readonly photoToFlashcards: PhotoToFlashcardsUseCase,
    private readonly usersRepository: UsersRepository,
    private readonly planHolds: ConnectorPlanHolds,
    private readonly baseUrl: string = mcpBaseUrl()
  ) {}

  async photoToDeck(
    input: PhotoDeckInput,
    owner: string,
    locals: Record<string, unknown>
  ): Promise<PhotoDeckResult> {
    const photo = await this.readPhoto(input);
    const generated = await this.generatePhotoCards({
      imageBase64: photo.imageBase64,
      mediaType: photo.mediaType,
      deckName: '',
      owner,
      isPaying: isPaying(locals),
      consentedProvider: consentedChatProviderOf(locals),
      imageDimensions: { width: photo.width, height: photo.height },
      includeSourceImage: input.includeSourceImage,
      density: input.density,
      mode: input.mode,
      usageSurface: 'photo_to_deck_mcp',
    });

    return {
      cards: generated.cards.map(({ front, back }) => ({ front, back })),
      count: generated.cardCount,
      summary: `${generated.cardCount} cards from your photo. Review them, then call create_deck to build and download the deck.`,
    };
  }

  private async readPhoto(input: PhotoDeckInput): Promise<DecodedPhoto> {
    if (input.photo == null) {
      return decodePhotoInput(input.image ?? '');
    }
    const buffer = await this.downloadPhoto(input.photo.download_url);
    return decodePhotoBuffer(buffer, buffer.toString('base64'));
  }

  private async downloadPhoto(url: string): Promise<Buffer> {
    try {
      const response = await withDeadline(MCP_URL_FETCH_DEADLINE_MS, (signal) =>
        instrumentedAxios.get<ArrayBuffer>('mcp', url, {
          responseType: 'arraybuffer',
          maxContentLength: MAX_PHOTO_BYTES,
          signal,
        })
      );
      return Buffer.from(response.data);
    } catch (error) {
      console.warn(
        `[mcp] photo download failed: ${error instanceof Error ? error.name : 'unknown'}`
      );
      throw new Error(
        "Couldn't download the photo. Attach it again, up to 10 MB."
      );
    }
  }

  private async generatePhotoCards(
    input: Parameters<PhotoToFlashcardsUseCase['generateCards']>[0]
  ) {
    try {
      return await this.photoToFlashcards.generateCards(input);
    } catch (error) {
      if (isThrowawayEmailPhotoError(error)) {
        throw new ThrowawayEmailPhotoError(input.owner, error.message);
      }
      if (isFreePhotoQuotaError(error)) {
        throw photoLimitReached(
          input.owner,
          (error as { code?: unknown }).code,
          error.used,
          error.limit
        );
      }
      throw error;
    }
  }

  async listMyDecks(owner: string, limit = 20): Promise<DeckListResult> {
    const cappedLimit = Math.min(Math.max(limit, 1), 100);
    const jobs = await this.jobLister.getJobsByOwner(owner);
    const decks = jobs.slice(0, cappedLimit).map((job) => ({
      jobId: job.object_id,
      title: job.title ?? 'Untitled deck',
      status: job.status,
      downloadUrl:
        job.download_key != null ? this.jobDownloadUrl(job.object_id) : null,
      previewable: hasPreviewableDeck(job),
    }));
    const listing: DeckListing = { decks, total: jobs.length };
    if (jobs.length > decks.length) {
      listing.note = `Showing ${decks.length} of ${jobs.length} decks, newest first. Pass a higher limit for more.`;
    }
    if (jobs.length > 0) {
      return { listing, empty: false };
    }
    if (await this.mayHaveHeldDeck(owner)) {
      return { listing, empty: false };
    }
    listing.note = NO_DECKS_YET_NOTE;
    return { listing, empty: true };
  }

  private async mayHaveHeldDeck(owner: string): Promise<boolean> {
    try {
      return await this.planHolds.hasWaitingHold(owner);
    } catch (error) {
      console.warn('[mcp] held deck read failed', errorName(error));
      return true;
    }
  }

  async getDeckPreview(
    owner: string,
    identifier: string,
    page = 0,
    pageSize = PREVIEW_CARD_LIMIT
  ): Promise<DeckPreview> {
    const { key, job } = await this.resolveDeckKey(owner, identifier);
    const storageKey = await this.downloadService.findStoredKey(owner, key);
    if (storageKey == null) {
      throw new Error('Upload not found.');
    }
    const parsed = await this.previewService.load(
      `${owner}:${key}`,
      this.downloadService.storedDeckSource(storageKey, this.storage)
    );
    if (parsed == null) {
      throw new Error('Upload not found.');
    }
    const meta = this.previewService.getMeta(parsed);
    const mediaBaseUrl = `/api/apkg/${encodeURIComponent(key)}/media/`;
    const cappedPageSize = Math.min(Math.max(pageSize, 1), 50);
    const safePage = Math.max(page, 0);
    const cardsPage = this.previewService.getCardsPage(
      parsed,
      safePage * cappedPageSize,
      cappedPageSize,
      mediaBaseUrl
    );
    const sampleCards = this.toSampleCards(
      parsed,
      cardsPage.cards,
      this.deckIsReversible(parsed),
      meta.decks.length > 1
    );
    const shownThrough = safePage * cappedPageSize + sampleCards.length;
    const preview: DeckPreview = {
      cardCount: meta.totalCards,
      deckCount: meta.decks.length,
      decks: meta.decks.map((deck) => ({
        name: deck.fullName,
        cardCount: deck.cardCount,
      })),
      sampleCards,
      ...deckFacts(parsed),
    };
    if (job != null) {
      if (job.title != null) preview.title = job.title;
      // A deck this server built keeps its no-login capability link; any
      // other job gets the signed-in link list_my_decks already returns.
      preview.downloadUrl =
        job.type === 'mcp'
          ? this.mcpDeckDownloadUrl(job.object_id)
          : this.jobDownloadUrl(job.object_id);
    }
    if (meta.totalCards > shownThrough) {
      preview.note = `Showing cards ${safePage * cappedPageSize + 1}–${shownThrough} of ${meta.totalCards}. Pass page (0-based) and pageSize for more.`;
    }
    return preview;
  }

  private async resolveDeckKey(
    owner: string,
    identifier: string
  ): Promise<{ key: string; job?: JobWithDownloadKey }> {
    const jobs = await this.jobLister.getJobsByOwner(owner);
    const job = jobs.find((entry) => entry.object_id === identifier);
    if (job) {
      if (job.download_key != null && hasPreviewableDeck(job)) {
        return { key: job.download_key, job };
      }
      throw whyJobHasNoPreview(job);
    }
    if (APKG_KEY_PATTERN.test(identifier)) {
      return { key: identifier };
    }
    throw new Error('Deck not found.');
  }

  private jobDownloadUrl(objectId: string): string {
    return `${this.baseUrl}/api/upload/jobs/${objectId}/download`;
  }

  private mcpDeckDownloadUrl(objectId: string): string {
    return `${this.baseUrl}/api/mcp/decks/${objectId}/download`;
  }

  async convertToDeck(
    input: ConvertInput,
    owner: string,
    locals: Record<string, unknown>
  ): Promise<ConvertResult> {
    const file = await this.buildFile(input);
    if (file == null) {
      return {
        kind: 'error',
        message:
          'Nothing to convert. Pass an attached file in the file field, the text in the text field with its file name in filename, or a public https link in the url field.',
      };
    }
    const res = await this.runUpload(
      file,
      locals,
      mcpOptionsToCardSettings(input.options)
    );
    const mapped = await this.mapUploadResult(res, owner, file.originalname);
    const result = await this.withAllowanceUsedNotice(mapped, owner, locals);
    if (result.kind !== 'deck') {
      return result;
    }
    const clozePresent =
      input.options?.noteType === 'cloze'
        ? hasClozeMarkup(this.clozeCheckText(input, file))
        : false;
    const { applied, ignored } = buildAppliedOptions(
      input.options,
      clozePresent,
      true,
      Boolean(isCSVFile(file.originalname))
    );
    return { ...result, applied, ...(ignored ? { ignored } : {}) };
  }

  // Test arm only: a deck delivered in full when no free cards are left says
  // so once, with the reset date and no link. A picture counts as a photo and
  // not as cards, so the copy never says this deck used them up. A failed usage
  // read never costs the user a deck that was already made.
  private async withAllowanceUsedNotice(
    result: ConvertResult,
    owner: string,
    locals: Record<string, unknown>
  ): Promise<ConvertResult> {
    if (
      result.kind !== 'deck' ||
      result.plan_notice != null ||
      !isTestArm(owner) ||
      isPaying(locals)
    ) {
      return result;
    }
    try {
      const { remaining } = cardAllowanceFor(
        await this.usersRepository.getCardUsage(owner)
      );
      return remaining <= 0
        ? { ...result, plan_notice: allowanceUsedNotice() }
        : result;
    } catch {
      return result;
    }
  }

  private clozeCheckText(input: ConvertInput, file: UploadedFile): string {
    if (
      input.file == null &&
      typeof input.text === 'string' &&
      input.text.length > 0
    ) {
      return input.text;
    }
    return file.buffer.subarray(0, MAX_TEXT_BYTES).toString('utf-8');
  }

  async createDeck(
    cards: McpCard[],
    deckName: string | undefined,
    options: McpCreateDeckOptions | undefined,
    owner: string,
    locals: Record<string, unknown>
  ): Promise<ConvertResult> {
    if (!Array.isArray(cards) || cards.length === 0) {
      return { kind: 'error', message: 'Provide at least 1 card.' };
    }
    if (cards.length > MAX_CREATE_DECK_CARDS) {
      return {
        kind: 'error',
        message: `Too many cards — the limit is ${MAX_CREATE_DECK_CARDS}. Split into smaller decks.`,
      };
    }
    if (cards.some((card) => card.front == null || card.front.trim() === '')) {
      return { kind: 'error', message: 'Every card needs a non-empty front.' };
    }

    const title =
      deckName != null && deckName.trim().length > 0
        ? deckName.trim()
        : DEFAULT_DECK_NAME;

    if (hasSubdecks(cards)) {
      return this.createSubdeckDeck(cards, title, options, owner, locals);
    }

    const markdown = serializeCardsToMarkdown(cards);
    const buffer = Buffer.from(markdown, 'utf-8');
    if (buffer.byteLength > MAX_TEXT_BYTES) {
      return { kind: 'error', message: OVER_SIZE_MESSAGE };
    }

    const file: UploadedFile = {
      originalname: getSafeFilename(`${title}.md`),
      size: buffer.byteLength,
      buffer,
    };
    const res = await this.runUpload(file, locals, {
      deckName: title,
      ...mcpOptionsToCardSettings(options),
    });
    const mapped = await this.mapUploadResult(res, owner, title, cards.length);
    const result = await this.withAllowanceUsedNotice(mapped, owner, locals);
    if (result.kind === 'error') {
      return this.isNoCardError(result) && this.everyBackEmpty(cards)
        ? { ...result, message: EMPTY_BACK_MESSAGE }
        : result;
    }
    if (result.kind !== 'deck') {
      return result;
    }
    const withCount =
      result.cardCount == null
        ? { ...result, cardCount: cards.length }
        : result;
    if (options == null) {
      return withCount;
    }
    const clozePresent =
      options.noteType === 'cloze' ? hasClozeMarkup(markdown) : false;
    const inputAnswerTypable =
      options.noteType === 'input'
        ? cards.every(
            (card) =>
              card.back.length <= MAX_TYPABLE_BACK_CHARS &&
              isTypableAnswer(card.back)
          )
        : true;
    const { applied, ignored } = buildAppliedOptions(
      options,
      clozePresent,
      inputAnswerTypable
    );
    return {
      ...withCount,
      applied,
      ...(ignored ? { ignored } : {}),
    };
  }

  private async createSubdeckDeck(
    cards: McpCard[],
    title: string,
    options: McpCreateDeckOptions | undefined,
    owner: string,
    locals: Record<string, unknown>
  ): Promise<ConvertResult> {
    const combined = serializeCardsToMarkdown(cards);
    if (Buffer.byteLength(combined, 'utf-8') > MAX_TEXT_BYTES) {
      return { kind: 'error', message: OVER_SIZE_MESSAGE };
    }

    const groups = groupCardsBySubdeck(title, cards);
    const cardReservation = new MonthlyCardReservation(this.usersRepository);
    try {
      return await this.reserveAndBuildSubdeckDeck(
        { title, cards, groups, options },
        owner,
        locals,
        cardReservation
      );
    } catch (error) {
      const refusal = parseRefusalResult(error);
      if (refusal == null) throw error;
      return refusal;
    } finally {
      cardReservation.release();
    }
  }

  private async reserveAndBuildSubdeckDeck(
    deck: {
      title: string;
      cards: McpCard[];
      groups: SubdeckGroup[];
      options: McpCreateDeckOptions | undefined;
    },
    owner: string,
    locals: Record<string, unknown>,
    cardReservation: MonthlyCardReservation
  ): Promise<ConvertResult> {
    const { title, cards, groups, options } = deck;
    try {
      await cardReservation.reserve({
        userId: owner,
        candidateCardCount: cards.length,
        isPaying: isPaying(locals),
      });
    } catch (error) {
      if (error instanceof MonthlyLimitError) {
        return this.subdeckDeckOverLimit(
          deck,
          owner,
          locals,
          error,
          cardReservation
        );
      }
      throw error;
    }

    let built: Awaited<ReturnType<McpToolsService['buildSubdeckDeck']>>;
    try {
      built = await this.buildSubdeckDeck(
        title,
        groups,
        options,
        owner,
        { isFree: !isPaying(locals) },
        cardReservation
      );
    } catch (error) {
      if (error instanceof MonthlyLimitError) {
        return this.subdeckDeckOverLimit(
          deck,
          owner,
          locals,
          error,
          cardReservation
        );
      }
      throw error;
    }
    return this.withAllowanceUsedNotice(
      {
        ...built,
        summary: subdeckSummary(title, built.cardCount, groups.length),
      },
      owner,
      locals
    );
  }

  // The first subdeck fills before the next one starts. The hold keeps every
  // card with its subdeck, so a plan builds the full deck as it was asked for.
  private async subdeckDeckOverLimit(
    deck: {
      title: string;
      cards: McpCard[];
      groups: SubdeckGroup[];
      options: McpCreateDeckOptions | undefined;
    },
    owner: string,
    locals: Record<string, unknown>,
    limit: MonthlyLimitError,
    cardReservation: MonthlyCardReservation
  ): Promise<ConvertResult> {
    const { title, cards, groups, options } = deck;
    refuseUnreadableCards(groups);
    const totalCards = cards.length;
    const heldFile = subdeckCardListFile(title, cards);
    const requestId =
      typeof locals.requestId === 'string' ? locals.requestId : undefined;
    const fits = firstCardsInDeckOrder(groups, limit.remaining);
    const delivered = fits.reduce((sum, group) => sum + group.cards.length, 0);
    const holdWholeDeck = async (refusal: MonthlyLimitError) => {
      const heldUntil = await this.planHolds.holdForPlan(
        owner,
        heldFile,
        totalCards,
        {},
        requestId
      );
      const terms = await this.freeTermsFor(owner, refusal.deck_cap);
      return heldUntil == null
        ? monthlyLimitResult(owner, terms, totalCards)
        : heldForPlanResult(owner, title, totalCards, heldUntil, terms);
    };
    if (delivered === 0) {
      return holdWholeDeck(limit);
    }
    let built: Awaited<ReturnType<McpToolsService['buildSubdeckDeck']>>;
    try {
      built = await this.buildSubdeckDeck(
        title,
        fits,
        options,
        owner,
        { isFree: !isPaying(locals) },
        cardReservation
      );
    } catch (error) {
      if (error instanceof MonthlyLimitError) {
        return holdWholeDeck(error);
      }
      throw error;
    }
    const heldBack = totalCards - delivered;
    const heldUntil = await this.planHolds.holdPartForPlan(
      owner,
      heldFile,
      delivered,
      heldBack,
      {},
      requestId
    );
    return {
      ...built,
      ...this.partialDeliveryFields(
        owner,
        title,
        delivered,
        heldBack,
        0,
        heldUntil,
        await this.freeTermsFor(owner, limit.deck_cap)
      ),
    };
  }

  private async buildSubdeckDeck(
    title: string,
    groups: SubdeckGroup[],
    options: McpCreateDeckOptions | undefined,
    owner: string,
    exportAs: { isFree: boolean },
    cardReservation: MonthlyCardReservation
  ) {
    const cardCount = groups.reduce(
      (sum, group) => sum + group.cards.length,
      0
    );
    const apkg = await exportSubdeckApkg(title, groups, exportAs);

    const filename = getDeckFilename(title);
    const objectId = randomUUID();
    await cardReservation.count(owner, cardCount);
    try {
      await this.deckPersistence.persist(owner, objectId, filename, apkg);
    } catch (error) {
      await cardReservation.giveBack();
      throw error;
    }

    const preview = await this.previewFromBytes(apkg, `mcp:${objectId}`);
    const subdecks = groups
      .map((group) => ({ deck: group.deck, cards: group.cards.length }))
      .sort((a, b) => a.deck.localeCompare(b.deck));
    const applied: AppliedOptions = {
      noteType: 'basic',
      tags: [],
      tts: { enabled: false },
      subdecks,
    };
    const ignored = this.subdeckIgnoredOptions(options);
    return {
      kind: 'deck' as const,
      jobId: objectId,
      cardCount,
      filename,
      downloadUrl: this.mcpDeckDownloadUrl(objectId),
      ...preview,
      applied,
      ...(ignored ? { ignored } : {}),
    };
  }

  private subdeckIgnoredOptions(
    options: McpCreateDeckOptions | undefined
  ): IgnoredOption[] | undefined {
    const ignored: IgnoredOption[] = [];
    if (options?.noteType != null && options.noteType !== 'basic') {
      ignored.push({
        option: 'noteType',
        requested: options.noteType,
        reason:
          'Cards with a deck field always build as Basic; noteType only applies when no card sets deck.',
      });
    }
    if (options?.tags != null && options.tags.length > 0) {
      ignored.push({
        option: 'tags',
        requested: options.tags,
        reason:
          'Cards with a deck field always build with no tags; tags only apply when no card sets deck.',
      });
    }
    return ignored.length > 0 ? ignored : undefined;
  }

  // Only a no-cards failure is about the backs; a card-limit or server error
  // keeps its own message even when every back happens to be blank.
  private isNoCardError(result: ConvertResult): boolean {
    return (
      result.kind === 'error' &&
      result.code != null &&
      NO_CARD_CODES.has(result.code)
    );
  }

  private everyBackEmpty(cards: McpCard[]): boolean {
    return cards.every((card) => !hasVisibleContent(card.back));
  }

  private async runUpload(
    file: UploadedFile,
    locals: Record<string, unknown>,
    body: Record<string, unknown> = {}
  ): Promise<CapturingResponse> {
    const req = {
      files: [file],
      body,
      headers: {},
      cookies: {},
    } as unknown as express.Request;
    const res = new CapturingResponse(req);
    // The synthetic request carries no headers or path, so nothing downstream
    // can tell an MCP conversion from a browser upload. UploadService reads this
    // to record the entry point on the conversion score.
    res.locals = { ...locals, mcp_auth: true };
    await this.uploadEntry(req, res as unknown as express.Response);
    return res;
  }

  private async previewFromBytes(
    buffer: Buffer,
    cacheKey: string
  ): Promise<DeckPreviewFields | null> {
    try {
      const parsed = await this.previewService.parse(cacheKey, buffer);
      const meta = this.previewService.getMeta(parsed);
      const page = this.previewService.getCardsPage(
        parsed,
        0,
        PREVIEW_CARD_LIMIT,
        ''
      );
      const reversible = this.deckIsReversible(parsed);
      const multiDeck = meta.decks.length > 1;
      const sampleCards = this.toSampleCards(
        parsed,
        page.cards,
        reversible,
        multiDeck
      );
      this.ensureReverseSample(parsed, reversible, multiDeck, sampleCards);
      return {
        deckCount: meta.decks.length,
        decks: meta.decks.map((deck) => ({
          name: deck.fullName,
          cardCount: deck.cardCount,
        })),
        sampleCards,
        ...deckFacts(parsed),
      };
    } catch {
      return null;
    }
  }

  private deckIsReversible(parsed: ParsedApkg): boolean {
    const noteTypes = parsed.collection?.noteTypes;
    if (!(noteTypes instanceof Map)) {
      return false;
    }
    for (const noteType of noteTypes.values()) {
      if (
        noteType.type === 0 &&
        Array.isArray(noteType.templates) &&
        noteType.templates.length >= 2
      ) {
        return true;
      }
    }
    return false;
  }

  private toSampleCards(
    parsed: ParsedApkg,
    cards: RenderedCard[],
    reversible: boolean,
    multiDeck: boolean
  ): SampleCard[] {
    return cards.map((card) =>
      this.toSampleCard(parsed, card, reversible, multiDeck)
    );
  }

  // tags and deck are set only when they carry information, so a plain
  // single-deck sample keeps the { front, back } shape it always had.
  private toSampleCard(
    parsed: ParsedApkg,
    card: RenderedCard,
    reversible: boolean,
    multiDeck: boolean
  ): SampleCard {
    const sample: SampleCard = { front: card.front, back: card.back };
    if (reversible) {
      sample.direction = card.ord === 0 ? 'forward' : 'reverse';
    }
    const tags = cardTags(parsed, card.id);
    if (tags.length > 0) sample.tags = tags;
    if (multiDeck && card.deckName.length > 0) sample.deck = card.deckName;
    return sample;
  }

  private ensureReverseSample(
    parsed: ParsedApkg,
    reversible: boolean,
    multiDeck: boolean,
    sampleCards: SampleCard[]
  ): void {
    if (!reversible) {
      return;
    }
    if (sampleCards.some((card) => card.direction === 'reverse')) {
      return;
    }
    const reverseIndex = parsed.collection.cards.findIndex(
      (card) => card.ord >= 1
    );
    if (reverseIndex < 0) {
      return;
    }
    const extra = this.previewService.getCardsPage(parsed, reverseIndex, 1, '');
    const card = extra.cards[0];
    if (card) {
      sampleCards.push(this.toSampleCard(parsed, card, true, multiDeck));
    }
  }

  private async buildFile(input: ConvertInput): Promise<UploadedFile | null> {
    if (input.file != null) {
      const buffer = await this.downloadAttachedFile(input.file.download_url);
      const name = getSafeFilename(
        input.filename ?? input.file.file_name ?? ATTACHED_FILE_FALLBACK_NAME
      );
      return { originalname: name, size: buffer.byteLength, buffer };
    }
    if (typeof input.text === 'string' && input.text.length > 0) {
      const buffer = Buffer.from(input.text, 'utf-8');
      if (buffer.byteLength > MAX_TEXT_BYTES) {
        throw new Error('Text is over the 5 MB limit. Try splitting it.');
      }
      const name = getSafeFilename(input.filename ?? 'deck.md');
      return { originalname: name, size: buffer.byteLength, buffer };
    }
    if (typeof input.url === 'string' && input.url.length > 0) {
      const url = input.url;
      if (!isHttpsUrl(url)) {
        throw new Error(NOT_HTTPS_URL_MESSAGE);
      }
      const response = await withDeadline(MCP_URL_FETCH_DEADLINE_MS, (signal) =>
        instrumentedAxios.get<ArrayBuffer>('mcp', url, {
          responseType: 'arraybuffer',
          maxContentLength: MAX_URL_BYTES,
          signal,
        })
      );
      const buffer = Buffer.from(response.data);
      const name = getSafeFilename(
        input.filename ?? this.filenameFromUrl(input.url)
      );
      return { originalname: name, size: buffer.byteLength, buffer };
    }
    return null;
  }

  private async downloadAttachedFile(url: string): Promise<Buffer> {
    try {
      const response = await withDeadline(MCP_URL_FETCH_DEADLINE_MS, (signal) =>
        instrumentedAxios.get<ArrayBuffer>('mcp', url, {
          responseType: 'arraybuffer',
          maxContentLength: MAX_URL_BYTES,
          signal,
        })
      );
      return Buffer.from(response.data);
    } catch (error) {
      console.warn(
        `[mcp] attached file download failed: ${error instanceof Error ? error.name : 'unknown'}`
      );
      throw new Error(
        "Couldn't download the attached file. Attach it again, up to 100 MB, or send its text in the text field with its file name in filename."
      );
    }
  }

  private filenameFromUrl(url: string): string {
    try {
      const parsed = new URL(url);
      const last = parsed.pathname.split('/').filter(Boolean).pop();
      return last && last.length > 0 ? last : 'deck.html';
    } catch {
      return 'deck.html';
    }
  }

  private async mapUploadResult(
    res: CapturingResponse,
    owner: string,
    fallbackTitle: string,
    candidateCards?: number
  ): Promise<ConvertResult> {
    if (res.statusCode === 202 && this.isJobBody(res.body)) {
      return {
        kind: 'processing',
        jobId: res.body.jobId,
        summary: 'Your deck is generating. Check list_my_decks for the result.',
      };
    }
    if (this.isBatchBody(res.body)) {
      const decks = res.body.decks.map((deck) => ({
        name: deck.name,
        downloadUrl: deck.downloadUrl,
      }));
      return {
        kind: 'batch',
        deckCount: decks.length,
        decks,
        summary: `${decks.length} decks ready to download.`,
      };
    }
    if (res.statusCode === 200 && res.bodyBuffer != null) {
      return this.persistDeckResult(res.bodyBuffer, res, owner, fallbackTitle);
    }
    if (res.redirectedTo?.startsWith(CARD_LIMIT_REDIRECT_PREFIX)) {
      const held = await this.holdOverLimitDeck(res, owner, fallbackTitle);
      if (held != null) {
        return held;
      }
      return monthlyLimitResult(
        owner,
        await this.freeTermsFor(owner, deckCardCapOf(res)),
        candidateCards,
        this.cardsOverLimit(res) ?? candidateCards
      );
    }
    const code = this.errorCode(res.body);
    if (code === THROWAWAY_EMAIL_PHOTO_CODE) {
      return {
        kind: 'error',
        code,
        message: new ThrowawayEmailPhotoError(
          owner,
          this.errorMessage(res.body, code)
        ).message,
      };
    }
    const photoQuota = this.photoQuotaFromBody(res);
    if (photoQuota != null) {
      return {
        kind: 'error',
        code: MONTHLY_PHOTO_LIMIT_CODE,
        message: photoLimitReached(
          owner,
          code,
          photoQuota.used,
          photoQuota.limit
        ).message,
      };
    }
    return {
      kind: 'error',
      message: this.errorMessage(res.body, code),
      ...(code != null ? { code } : {}),
    };
  }

  private async freeTermsFor(
    owner: string,
    deckCap: number | null
  ): Promise<FreeCardTerms> {
    if (deckCap != null) {
      return freeCardTerms(deckCap, true);
    }
    try {
      const usage = await this.usersRepository.getCardUsage(owner);
      return freeCardTerms(null, usage.disposable_email === true);
    } catch (error) {
      console.warn('[mcp] card terms read failed', errorName(error));
      return UNKNOWN_FREE_TERMS;
    }
  }

  private cardsOverLimit(res: CapturingResponse): number | null {
    const overLimit = Number(res.get('X-Cards-Over-Limit'));
    return Number.isInteger(overLimit) && overLimit > 0 ? overLimit : null;
  }

  private async holdOverLimitDeck(
    res: CapturingResponse,
    owner: string,
    fallbackTitle: string
  ): Promise<ConvertResult | null> {
    const overLimit = this.cardsOverLimit(res);
    const file = (res.req.files as unknown as UploadedFile[] | undefined)?.[0];
    if (overLimit == null || file == null) {
      return null;
    }
    const body = (res.req.body ?? {}) as Record<string, unknown>;
    const requestId = res.locals.requestId;
    const heldUntil = await this.planHolds.holdForPlan(
      owner,
      file,
      overLimit,
      body,
      typeof requestId === 'string' ? requestId : undefined
    );
    if (heldUntil == null) {
      return null;
    }
    const deckName =
      typeof body.deckName === 'string' && body.deckName.trim() !== ''
        ? body.deckName
        : fallbackTitle.replace(/\.[^.]+$/, '');
    return heldForPlanResult(
      owner,
      deckName,
      overLimit,
      heldUntil,
      await this.freeTermsFor(owner, deckCardCapOf(res))
    );
  }

  private async persistDeckResult(
    bytes: Buffer,
    res: CapturingResponse,
    owner: string,
    fallbackTitle: string
  ): Promise<ConvertResult> {
    const cardCountHeader = res.get('X-Card-Count');
    const cardCount = cardCountHeader != null ? Number(cardCountHeader) : null;
    const filename = decodeFileNameHeader(res.get('File-Name') ?? null);
    const title = filename ?? fallbackTitle;
    const objectId = randomUUID();
    await this.deckPersistence.persist(owner, objectId, title, bytes);
    const downloadUrl = this.mcpDeckDownloadUrl(objectId);
    const preview = await this.previewFromBytes(bytes, `mcp:${objectId}`);
    const heldBack = Number(res.get('X-Cards-Held-Back') ?? 0);
    const leftOut = Number(res.get('X-Cards-Left-Out') ?? 0);
    const leftOutFields =
      Number.isInteger(leftOut) && leftOut > 0
        ? { cards_left_out: leftOut, leftOutText: leftOutSentence(leftOut) }
        : null;
    if (cardCount != null && Number.isInteger(heldBack) && heldBack > 0) {
      const partial = this.partialDeliveryFields(
        owner,
        title,
        cardCount,
        heldBack,
        leftOutFields?.cards_left_out ?? 0,
        heldUntilFromHeaders(res),
        await this.freeTermsFor(owner, deckCardCapOf(res))
      );
      return {
        kind: 'deck',
        jobId: objectId,
        cardCount,
        filename,
        downloadUrl,
        ...preview,
        ...partial,
        ...(leftOutFields == null
          ? {}
          : {
              summary: partial.summary + leftOutFields.leftOutText,
              cards_left_out: leftOutFields.cards_left_out,
            }),
      };
    }
    const summary =
      cardCount != null
        ? `${cardCount} cards. Ready to download.`
        : 'Deck ready to download.';
    return {
      kind: 'deck',
      jobId: objectId,
      cardCount,
      filename,
      downloadUrl,
      ...preview,
      summary: summary + (leftOutFields?.leftOutText ?? ''),
      ...(leftOutFields == null
        ? {}
        : { cards_left_out: leftOutFields.cards_left_out }),
    };
  }

  private partialDeliveryFields(
    owner: string,
    title: string,
    delivered: number,
    heldBack: number,
    leftOut: number,
    heldUntil: Date | null,
    terms: FreeCardTerms
  ) {
    trackPlanPaywall(owner, 'partial', {
      partial: true,
      cards_held_back: heldBack,
      held_for_plan: heldUntil != null,
      cards_delivered: delivered,
    });
    const plansUrl = connectorPlansUrl(owner, 'partial', heldUntil);
    const summary = `Deck ready: ${noticeDeckName(title)}. ${delivered} of ${delivered + heldBack} cards.`;
    if (isTestArm(owner)) {
      const handoff = partialHandoff(
        plansUrl,
        delivered,
        heldBack,
        leftOut,
        heldUntil,
        terms
      );
      const next_step: McpNextStep = {
        ...handoff.fields,
        plans_url: plansUrl,
        upgrade_url: plansUrl,
        cards_held_back: heldBack,
        ...(heldUntil == null ? {} : { held_until: isoDate(heldUntil) }),
      };
      return {
        summary,
        cards_held_back: heldBack,
        cards_delivered: delivered,
        next_step,
        plan_notice: handoff.notice,
      };
    }
    const next_step = heldPlanStep(plansUrl, heldBack, delivered, heldUntil);
    return {
      summary,
      cards_held_back: heldBack,
      cards_delivered: delivered,
      next_step,
      plan_notice: [
        ...partialDeliveryLines(delivered, heldBack, heldUntil, terms),
        ...plansLines(next_step.plans_url),
      ].join('\n'),
    };
  }

  private isJobBody(body: unknown): body is { jobId: string } {
    return (
      typeof body === 'object' &&
      body != null &&
      typeof (body as { jobId?: unknown }).jobId === 'string'
    );
  }

  private isBatchBody(
    body: unknown
  ): body is { kind: 'batch'; decks: { name: string; downloadUrl: string }[] } {
    return (
      typeof body === 'object' &&
      body != null &&
      (body as { kind?: unknown }).kind === 'batch' &&
      Array.isArray((body as { decks?: unknown }).decks)
    );
  }

  private photoQuotaFromBody(
    res: CapturingResponse
  ): { used: number; limit: number } | null {
    const body = res.body as { used?: unknown; limit?: unknown } | undefined;
    if (
      res.statusCode !== 429 ||
      typeof body?.used !== 'number' ||
      typeof body.limit !== 'number'
    ) {
      return null;
    }
    return { used: body.used, limit: body.limit };
  }

  private errorCode(body: unknown): string | undefined {
    if (
      typeof body === 'object' &&
      body != null &&
      typeof (body as { code?: unknown }).code === 'string'
    ) {
      return (body as { code: string }).code;
    }
    return undefined;
  }

  private errorMessage(body: unknown, code: string | undefined): string {
    if (code != null && NO_CARD_CODES.has(code)) {
      return NO_CARDS_FOUND_MESSAGE;
    }
    if (
      typeof body === 'object' &&
      body != null &&
      typeof (body as { message?: unknown }).message === 'string'
    ) {
      return (body as { message: string }).message;
    }
    return GENERIC_CONVERT_ERROR;
  }
}
