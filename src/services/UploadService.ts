import express from 'express';
import type { AiFileFailure } from '../lib/claude/aiFileFailureReasons';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import {
  IUploadRepository,
  UploadConversionMeta,
} from '../data_layer/UploadRespository';
import {
  ExpiredHeldDeck,
  HeldDeckSource,
  IHeldDeckRepository,
} from '../data_layer/HeldDeckRepository';
import JobRepository from '../data_layer/JobRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { ISettingsRepository } from '../data_layer/SettingsRepository';
import { IConversionOutputStatsRepository } from '../data_layer/ConversionOutputStatsRepository';
import { IParsePathSignatureRepository } from '../data_layer/ParsePathSignatureRepository';
import { ICardGuidLedgerRepository } from '../data_layer/CardGuidLedgerRepository';
import { IAiCardFingerprintRepository } from '../data_layer/AiCardFingerprintRepository';
import { IAiRequestCostReader } from '../data_layer/AiUsageMetricsRepository';
import { CREDIT_UNIT_USD } from '../lib/claude/aiCredits/balance';
import { getConversionResultCache } from '../data_layer/ConversionResultCacheRepository';
import ErrorHandler, {
  sendErrorResponse,
  shareErrorForDebugging,
} from '../routes/middleware/ErrorHandler';
import CardOption from '../lib/parser/Settings';
import Workspace from '../lib/parser/WorkSpace';
import getDeckFilename from '../lib/anki/getDeckFilename';
import { groupCardsBySubdeck } from './mcp/composeSubdecks';
import { exportSubdeckApkg } from './mcp/buildSubdeckDecks';
import { readSubdeckCardList } from './mcp/subdeckCardList';
import { logEmptyBackAttribution } from '../lib/parser/logEmptyBackAttribution';
import type { IssuedCardGuid, KnownGuids } from '../lib/anki/guidLedgerTypes';
import {
  UPLOAD_IDENTITY_PREFIX,
  buildUploadIdentityLedger,
} from '../lib/anki/uploadCardIdentity';
import type {
  UploadIdentityContext,
  UploadIdentityStats,
} from '../lib/parser/DeckParser';
import StorageHandler from '../lib/storage/StorageHandler';
import { logFileLabel } from '../lib/logging/logFileLabel';
import { errorWithoutObjectIds } from '../lib/log/errorWithoutObjectIds';
import {
  APKG_OVERSIZE_WARNING_RE,
  apkgOversizeWarning,
  apkgOversizeWarningText,
} from '../lib/upload/apkgOversizeWarning';
import {
  cardsIn,
  cardsNotMadeByClaude,
  decksToStore,
  type DeckToStore,
} from '../lib/upload/decksToStore';
import { runCancellableConversion } from '../lib/claude/conversionCancel';
import { runInProcessJob } from '../usecases/jobs/inProcessJobs';
import { trackJobOutcome } from '../usecases/jobs/jobOutcomes';
import type Package from '../lib/parser/Package';
import {
  DUPLICATE_GUID_WARNING_RE,
  duplicateGuidWarning,
  duplicateGuidWarningText,
} from '../lib/upload/duplicateGuidWarning';
import { countDuplicateGuids } from '../lib/anki/countDuplicateGuids';
import { latin1HeaderValue } from '../lib/upload/latin1HeaderValue';
import {
  CLAIM_INFERENCE_OFF,
  allowedHeldCardOptions,
} from '../lib/upload/heldCardOptions';
import { UploadedFile } from '../lib/storage/types';
import GeneratePackagesUseCase from '../usecases/uploads/GeneratePackagesUseCase';
import { toText } from './NotionService/BlockHandler/helpers/deckNameToText';
import { isPaying } from '../lib/isPaying';
import { isLimitError } from '../lib/misc/isLimitError';
import { readUploadStreamProgress } from '../lib/misc/uploadStreamProgress';
import { handleUploadLimitError } from '../controllers/Upload/helpers/handleUploadLimitError';
import { getUploadValidationError } from '../lib/upload/getUploadValidationError';
import { isImageOnlyUpload } from '../lib/upload/isImageOnlyUpload';
import { routedAwayFromClaude } from '../usecases/uploads/routedAwayFromClaude';
import {
  AGREED_AI_PROVIDER_FIELD,
  takeAgreedAiProvider,
  withUploadAiOff,
} from '../lib/upload/agreedAiProvider';
import { mergeStoredCardOptions } from '../lib/upload/mergeStoredCardOptions';
import { withDeckStyle } from '../lib/parser/buildDeckStyle';
import { withUserNoteTypes } from '../lib/claude/withUserNoteTypes';
import { decodeUploadImage } from '../lib/upload/decodeUploadImage';
import { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  EmptyDeckError,
  EmptyDeckReason,
} from '../usecases/jobs/EmptyDeckError';
import { UploadFileUnavailableError } from '../usecases/uploads/UploadFileUnavailableError';
import type { DeckScore } from '../lib/parser/scoreCandidateDeck';
import type { InducedRescue } from '../lib/parser/induction/candidateRules';
import { toCardCountBucket } from '../lib/analytics/cardCountBucket';
import { toPageCountBucket } from '../lib/analytics/pageCountBucket';
import { uploadInputFormat } from '../lib/analytics/uploadInputFormat';
import {
  claudeCardsByDefault,
  type UploadEntry,
} from '../lib/upload/claudeCardsDefault';
import {
  CONVERSION_FALLBACK_FILENAME,
  loadPdfImageFallbackNames,
  matchesPdfImageFallback,
} from '../infrastracture/adapters/fileConversion/pdfImageFallbackMarker';
import type {
  ConversionScoreSource,
  IConversionRuleScoresRepository,
} from '../data_layer/ConversionRuleScoresRepository';
import type { ConversionEngine } from '../lib/parser/conversionEngine';
import {
  CONVERSION_OUT_OF_MEMORY_REASON,
  CONVERSION_PROCESS_CRASHED_REASON,
  HTML_NESTED_TOO_DEEPLY_REASON,
  MARKDOWN_LIKELY_LOSSY_REASON,
  isPageLimitError,
  isUnreadablePdfError,
  jobFailureReasonCode,
  jobFailureReasonFromError,
  PDF_UNREADABLE_REASON,
} from '../usecases/jobs/jobFailureReason';
import { DeckTooLargeError } from '../lib/parser/exporters/DeckTooLargeError';
import {
  getAnonymousPassId,
  getMintedAnonId,
  getOwner,
} from '../lib/User/getOwner';
import {
  requestReadOwner,
  visitorReadOwner,
} from '../lib/htmlRead/htmlReadOwner';
import type { AiGiftMode } from '../lib/claude/aiCredits/gift/giftBalance';
import {
  restartAiGiftMode,
  uploadAiGiftMode,
  type RestartGift,
  type UploadGiftModeDeps,
} from '../lib/claude/aiCredits/gift/uploadGiftMode';
import { giftWouldPayForUpload } from '../lib/claude/aiCredits/gift/giftPaysForUpload';
import {
  releaseCreditMarker,
  takeCreditMarker,
  type CreditMarker,
} from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import { getAiGiftReaders } from '../data_layer/createAiGiftReaders';
import { giftNetworkHash } from '../lib/claude/aiCredits/gift/giftNetworkHash';
import { isExpectedUploadState } from '../lib/upload/isExpectedUploadState';
import {
  ZIP_PARTLY_RECOVERED_WARNING,
  ZIP_PARTLY_RECOVERED_WARNING_TEXT,
} from '../lib/zip/damagedZipMessage';
import {
  parseZipPhotoReadsCappedWarning,
  zipPhotoReadsCappedWarningText,
} from '../lib/zip/zipPhotoReadsCappedWarning';
import {
  logUploadCensuses,
  type CensusLogInput,
} from '../usecases/uploads/logUploadCensuses';
import { isWordDocumentTooLongError } from '../infrastracture/adapters/fileConversion/wordDocumentTooLong';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
  TagWorkBudget,
} from '../lib/parser/htmlTooLargeToParse';
import { formatDeckName } from '../lib/formatDeckName';
import {
  DECK_CARD_CAP_HEADER,
  monthlyLimitRefusalBody,
  monthlyLimitWallPath,
} from '../lib/User/monthlyLimitRefusal';
import {
  aiCreditHolderReaders,
  signedInWallArmFor,
  signedInWallArmProps,
  type SignedInWallArm,
} from '../lib/upload/signedInWallArm';
import {
  CheckMonthlyCardLimitUseCase,
  MonthlyCardReservation,
  MonthlyLimitError,
  AnonymousCardCapError,
} from '../usecases/users/CheckMonthlyCardLimitUseCase';
import {
  ANONYMOUS_CARD_CAP,
  cardAllowanceFor,
  MONTHLY_CARD_LIMIT,
} from '../lib/limits';
import { isSlowUpload } from '../lib/upload/asyncSlowUploads';
import { markUploadsHandedOff } from '../lib/upload/uploadHandOff';
import { isPartialDeliveryEligible } from '../usecases/uploads/isPartialDeliveryEligible';
import {
  isPlanHoldKey,
  MAX_PLAN_HOLDS,
  planHoldKey,
} from '../usecases/uploads/ClaimHeldDeckUseCase';
import {
  anonRecoveryKey,
  readRecoveryToken,
} from '../lib/upload/anonymousRecovery';
import {
  passFirstArmFor,
  passFirstArmProps,
  type PassFirstTestArm,
} from '../lib/upload/passFirstArm';
import {
  generateDeckInfo,
  DeckInfo,
  AiCreditsTrippedWithSalvage,
} from '../lib/claude/ClaudeService';
import CustomExporter from '../lib/parser/exporters/CustomExporter';
import Deck from '../lib/parser/Deck';
import {
  isDocxFile,
  isHTMLFile,
  isImageFile,
  isMarkdownFile,
} from '../lib/storage/checks';
import { mayBeArchive } from '../usecases/uploads/mayBeArchive';
import { isConnectorPlanHoldEligible } from '../lib/upload/isConnectorPlanHoldEligible';
import { BytesToMegaBytes, FileSizeInMegaBytes } from '../lib/misc/file';
import {
  isConversionChildCrashedError,
  isConversionTimedOutError,
  isConversionOutOfMemoryError,
  isWorkerTerminationError,
  WORKER_INTERRUPTED_REASON,
} from '../lib/workerTermination';
import { track } from './events/track';
import { withServerMarker } from '../lib/events/serverEventProps';
import { parseFirstTouch } from '../controllers/helpers/parseFirstTouch';
import { classifyDevice } from '../lib/analytics/classifyDevice';
import {
  validateUploadSource,
  UploadSource,
} from '../lib/upload/validateUploadSource';
import { uploadEntryProps } from '../lib/upload/uploadEntryProps';
import {
  isPdfPasswordSentinel,
  parsePdfPasswordSentinel,
} from '../lib/pdf/pdfPasswordSentinel';
import {
  PDF_CHOICE_PENDING_REASON,
  parsePdfFallbackChoiceSentinel,
} from '../lib/pdf/pdfFallbackChoice';
import {
  type AppliedWordLayout,
  blankShareBucket,
  toWordLayoutChoiceResponse,
  withoutWordLayoutFields,
  WordLayoutChoiceError,
} from '../lib/upload/wordLayoutChoice';
import {
  AI_CREDITS_BUSY_WARNING_CODE,
  AI_CREDITS_BUSY_WARNING_TEXT,
  AI_CREDITS_EXHAUSTED_WARNING_CODE,
  AI_CREDITS_PARTIAL_SLOW_WARNING_CODE,
  AI_CREDITS_PARTIAL_SLOW_WARNING_TEXT,
  AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
  AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT,
  AI_CREDITS_PARTIAL_WARNING_CODE,
  includesPartialCreditsWarning,
  AI_GIFT_BUSY_WARNING_CODE,
  AI_GIFT_BUSY_WARNING_TEXT,
  AiCreditsWarningAudience,
  aiCreditsExhaustedWarningText,
  aiCreditsPartialWarningText,
  aiCreditsWarningAudience,
  builtWithoutAiOnSpentCredits,
  includesAiCreditsWarning,
} from '../lib/claude/aiCredits/uploadWarning';
import {
  aiFileFailedWarning,
  aiFileFailedWarningText,
  aiFileFailureReason,
  aiFileFailures,
  isAiFileFailedWarning,
} from '../lib/claude/aiFileFailure';
import { CreditWindowReset } from '../lib/claude/aiCredits/allowance';
import {
  AiCreditsExhaustedError,
  getAiBudgetStatus,
  readAiBudgetStatus,
  takeCreditPaidStop,
} from '../lib/claude/aiSpendGuard';
import {
  agreedToAnotherAiProvider,
  aiProviderInForce,
  aiProviderSubjectOf,
  assertAiProviderChoiceBuilt,
  uploadAiSubjectOf,
  type AiProviderSubject,
} from '../lib/claude/providers/resolveCardModelProvider';
import { consentedChatProviderOf } from '../lib/claude/providers/chatConsent';
import type { CardModelProviderId } from '../lib/claude/providers/CardModelProvider';
import {
  AI_PROVIDER_CONSENT_REQUIRED_MESSAGE,
  AiProviderConsentRequiredError,
} from '../lib/claude/providers/AiProviderConsentRequiredError';
import {
  AiProviderStoppedError,
  AiProviderUnavailableError,
} from '../lib/claude/providers/AiProviderUnavailableError';
import {
  paidWithCredits,
  type UploadCreditFunding,
} from '../lib/claude/aiCredits/creditPaidUpload/creditPaidUpload';
import {
  readEmptyUpload,
  READING_MAX_BYTES,
  READING_MAX_FILES,
} from '../usecases/uploads/readEmptyUpload';
import { readableTextBytes } from '../lib/rtf/readableUpload';
import {
  plainTextLineShape,
  type PlainTextLineShape,
} from '../lib/upload/plainTextLineShape';
import type { EmptyUploadReading } from '../types/EmptyUploadReading';
import type { RescueCandidate } from '../types/RescueCandidate';
import { InMemoryRateLimiter } from '../lib/rateLimit/InMemoryRateLimiter';
import {
  hashIp,
  ipRateLimitBucket,
  resolveClientIp,
} from '../lib/rateLimit/ipHelpers';
import { analyticsAnonId } from '../lib/http/consentRegion';
import { generateAiPreview, type AiPreviewCard } from '../lib/claude/aiPreview';
import { extractPreviewText } from '../lib/upload/extractPreviewText';
import {
  isPreviewHoldKey,
  previewHoldKey,
} from '../lib/upload/anonymousAiPreview';
import { AiPreviewRateLimiter } from '../lib/upload/aiPreviewRateLimiter';
import { generateAnonymousAiPreview } from '../usecases/uploads/GenerateAnonymousAiPreviewUseCase';
import type { AiPreviewConversion } from '../usecases/uploads/ResumeAnonymousAiPreviewUseCase';
import type { PassHeldDeckConversion } from '../usecases/uploads/ClaimHeldDeckWithPassUseCase';

interface EmptyDeckResponse {
  code: 'empty_export';
  message: string;
  filename: string;
  docsLink: string;
  empty_reason: EmptyDeckReason;
  reading: EmptyUploadReading | null;
  rescue: RescueCandidate[];
}

interface MarkdownLossyResponse {
  code: 'markdown_likely_lossy';
  message: string;
  filename: string;
}

interface ImageOnlyResponse {
  code: 'image_only_no_text';
  message: string;
  filename: string;
  photoToDeckUrl: string;
}

const IMAGE_ONLY_NO_TEXT_MESSAGE =
  'These look like images with no text to read. Turn them into cards with Photo to Deck.';

const AI_FALLBACK_MAX_BYTES = 50 * 1024 * 1024;

interface DeckTooLargeResponse {
  message: string;
}

interface BatchDeckResult {
  name: string;
  filename: string;
  downloadUrl: string;
}

interface BatchUploadResponse {
  kind: 'batch';
  workspaceId: string;
  deckCount: number;
  decks: BatchDeckResult[];
  bulkUrl: string;
  warning?: string;
  warningCode?: string;
  droppedImageCount?: number;
  expiredNotionImageCount?: number;
  coloredTextPageCount?: number;
  emptyBackCount?: number;
  blankBackCount?: number;
  structureRescuedRule?: string;
  imageDropReason?: string;
}

export interface HeldUploadResponse {
  kind: 'held';
  cardCount: number;
  cardsHeldBack: number;
  totalCards: number;
  deckName: string;
  savedForHours: number;
  dayPassCard?: boolean;
  cookieMinted?: boolean;
  passFirstArm?: PassFirstTestArm;
}

export interface AiPreviewUploadResponse {
  kind: 'ai_preview';
  cardCount: number;
  cards: AiPreviewCard[];
}

const HOUR_MS = 60 * 60 * 1000;
const HELD_DECK_TTL_MS = 24 * HOUR_MS;
const HELD_DECK_IP_WINDOW_MS = 24 * 60 * 60 * 1000;
const HELD_DECK_PER_IP_MAX = 20;
const HELD_DECK_GLOBAL_MAX = 5000;
const SERVER_WRITE_ERRORS = new Set([
  'ENOSPC',
  'EACCES',
  'EMFILE',
  'EIO',
  'EROFS',
]);
const PLAN_HOLD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PLAN_HOLD_EVICTION_SCAN = 100;

export interface HeldSourceFile {
  originalname: string;
  buffer?: Buffer;
  path?: string;
}

export const MARKDOWN_HEURISTIC_WARNING =
  'Your Markdown file was processed using heuristic detection. For reliable results, use the nested bullet format or turn on AI cards in settings.';

export const DECK_TOO_LARGE_MESSAGE =
  'This export is too large to process in one go. Try splitting it into smaller pages, removing embedded images, or turning on AI cards in settings to process it in chunks.';

const STRAY_CLOZE_WARNING_RE = /^stray-cloze:(\d+)$/;

function strayClozeWarning(count: number): string {
  const subject = count === 1 ? '1 card contains' : `${count} cards contain`;
  return `${subject} cloze syntax like {{c1::text}} but cloze mode is off, so the braces show on the card. Turn on cloze mode and convert again.`;
}

function aiCreditsWarningText(
  warnings: string[],
  audience: AiCreditsWarningAudience | null
): string | null {
  if (warnings.includes(AI_CREDITS_PARTIAL_SLOW_WARNING_CODE)) {
    return AI_CREDITS_PARTIAL_SLOW_WARNING_TEXT;
  }
  if (warnings.includes(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE)) {
    return AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT;
  }
  if (warnings.includes(AI_CREDITS_PARTIAL_WARNING_CODE)) {
    return aiCreditsPartialWarningText(audience);
  }
  if (warnings.includes(AI_CREDITS_EXHAUSTED_WARNING_CODE)) {
    return aiCreditsExhaustedWarningText(audience);
  }
  return null;
}

// The exhausted copy promises a reset only when one is real. Pass holders
// (`resets: 'pass'`) have `isPaying` true but no reset inside the pass window,
// so the word chosen must come from the credit window's reset type, read from
// the same balance the guard uses, not from whether the user is paying.
async function readCreditWindowReset(
  userId: number
): Promise<CreditWindowReset | null> {
  const status = await getAiBudgetStatus(userId);
  return status.balance?.resets ?? null;
}

function uploadWarningCode(
  warnings: string[] | undefined,
  warningText: string | null
): string | null {
  if (warnings?.includes(AI_GIFT_BUSY_WARNING_CODE)) {
    return AI_GIFT_BUSY_WARNING_CODE;
  }
  if (warnings?.includes(AI_CREDITS_BUSY_WARNING_CODE)) {
    return AI_CREDITS_BUSY_WARNING_CODE;
  }
  if (warnings?.includes(AI_CREDITS_PARTIAL_SLOW_WARNING_CODE)) {
    return AI_CREDITS_PARTIAL_SLOW_WARNING_CODE;
  }
  if (warnings?.includes(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE)) {
    return AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE;
  }
  if (warnings?.includes(AI_CREDITS_PARTIAL_WARNING_CODE)) {
    return AI_CREDITS_PARTIAL_WARNING_CODE;
  }
  if (includesAiCreditsWarning(warnings)) {
    return AI_CREDITS_EXHAUSTED_WARNING_CODE;
  }
  if (warningText === ZIP_PARTLY_RECOVERED_WARNING_TEXT) {
    return ZIP_PARTLY_RECOVERED_WARNING;
  }
  const photoReadsCapped = firstZipPhotoReadsCapped(warnings);
  return photoReadsCapped != null && warningText === photoReadsCapped.text
    ? photoReadsCapped.code
    : null;
}

function firstZipPhotoReadsCapped(
  warnings: string[] | undefined
): { code: string; text: string } | null {
  for (const warning of warnings ?? []) {
    const notice = parseZipPhotoReadsCappedWarning(warning);
    if (notice != null) {
      return { code: warning, text: zipPhotoReadsCappedWarningText(notice) };
    }
  }
  return null;
}

export function resolveUploadWarning(
  warnings: string[] | undefined,
  audience: AiCreditsWarningAudience | null
): string | null {
  if (!warnings || warnings.length === 0) return null;
  for (const warning of warnings) {
    const oversize = APKG_OVERSIZE_WARNING_RE.exec(warning);
    if (oversize) return apkgOversizeWarningText(Number(oversize[1]));
  }
  const passwordWarning = warnings.find(
    (w) => w.includes('password-protected') && !isAiFileFailedWarning(w)
  );
  if (passwordWarning) return passwordWarning;
  if (warnings.includes(AI_GIFT_BUSY_WARNING_CODE)) {
    return AI_GIFT_BUSY_WARNING_TEXT;
  }
  if (warnings.includes(AI_CREDITS_BUSY_WARNING_CODE)) {
    return AI_CREDITS_BUSY_WARNING_TEXT;
  }
  const creditsWarning = aiCreditsWarningText(warnings, audience);
  if (creditsWarning) return creditsWarning;
  const failedFiles = aiFileFailedWarningText(warnings);
  if (failedFiles) return failedFiles;
  if (warnings.includes(ZIP_PARTLY_RECOVERED_WARNING)) {
    return ZIP_PARTLY_RECOVERED_WARNING_TEXT;
  }
  const photoReadsCapped = firstZipPhotoReadsCapped(warnings);
  if (photoReadsCapped != null) return photoReadsCapped.text;
  let duplicateGuids = 0;
  for (const warning of warnings) {
    const match = DUPLICATE_GUID_WARNING_RE.exec(warning);
    if (match) duplicateGuids += Number(match[1]);
  }
  if (duplicateGuids > 0) return duplicateGuidWarningText(duplicateGuids);
  if (warnings.includes('markdown-heuristic')) {
    return MARKDOWN_HEURISTIC_WARNING;
  }
  let strayCloze = 0;
  for (const warning of warnings) {
    const match = STRAY_CLOZE_WARNING_RE.exec(warning);
    if (match) strayCloze += Number(match[1]);
  }
  if (strayCloze > 0) return strayClozeWarning(strayCloze);
  return null;
}

function shippedRescueRule(
  packages: { inducedRule?: InducedRescue }[]
): string | undefined {
  const shipped = packages.find(
    (p) => p.inducedRule?.outcome === 'rescue_shipped'
  );
  return shipped?.inducedRule?.rule;
}

// The rule the user picked on the empty state, read off the deck that shipped
// rather than the request: a chosen rule the floor outran was never applied.
function chosenRescueRule(
  packages: { inducedRule?: InducedRescue }[]
): string | undefined {
  const chosen = packages.find(
    (p) => p.inducedRule?.outcome === 'rescue_chosen'
  );
  return chosen?.inducedRule?.rule;
}

function sumDroppedImages(packages: { droppedImageCount?: number }[]): number {
  return packages.reduce((sum, p) => sum + (p.droppedImageCount ?? 0), 0);
}

function sumExpiredNotionImages(
  packages: { expiredNotionImageCount?: number }[]
): number {
  return packages.reduce((sum, p) => sum + (p.expiredNotionImageCount ?? 0), 0);
}

function sumColoredTextPages(
  packages: { coloredTextPageCount?: number }[]
): number {
  return packages.reduce((sum, p) => sum + (p.coloredTextPageCount ?? 0), 0);
}

function sumMissingLocalImages(
  packages: { missingLocalImageCount?: number }[]
): number {
  return packages.reduce((sum, p) => sum + (p.missingLocalImageCount ?? 0), 0);
}

function sumPlainTextFallbackImages(
  packages: { plainTextFallbackImageCount?: number }[]
): number {
  return packages.reduce(
    (sum, p) => sum + (p.plainTextFallbackImageCount ?? 0),
    0
  );
}

export const NOTION_HTML_NO_FOLDER_REASON = 'notion_html_no_folder';

export const PLAIN_TEXT_FALLBACK_REASON = 'plain_text_fallback';

function isHtmlOnlyUpload(files: UploadedFile[]): boolean {
  return files.length > 0 && files.every((f) => isHTMLFile(f.originalname));
}

// A relative-path image drop in an HTML-only upload means the user dropped the
// Notion export's .html page without its image folder — the fix is to upload
// the whole .zip, not to edit the file. The plain-text fallback is a different
// cause: it reads a file with no recognised card structure as text, which keeps
// no images at all, so re-uploading the same file drops them again. It gets its
// own reason and honest copy. A remote/expired drop keeps the generic guidance,
// so it is deliberately excluded here.
function resolveImageDropReason(
  packages: {
    missingLocalImageCount?: number;
    plainTextFallbackImageCount?: number;
  }[],
  files: UploadedFile[]
): string | null {
  if (sumMissingLocalImages(packages) > 0 && isHtmlOnlyUpload(files)) {
    return NOTION_HTML_NO_FOLDER_REASON;
  }
  if (sumPlainTextFallbackImages(packages) > 0) {
    return PLAIN_TEXT_FALLBACK_REASON;
  }
  return null;
}

function isImageOnlyZip(reading: EmptyUploadReading | null): boolean {
  return (
    reading != null &&
    reading.kind === 'zip' &&
    reading.imageFiles > 0 &&
    reading.readable === 0 &&
    reading.archives === 0 &&
    reading.otherFiles === 0
  );
}

async function readUploadBytes(file: {
  buffer?: Buffer;
  path?: string;
}): Promise<Buffer | null> {
  if (file.buffer != null) {
    return file.buffer;
  }
  if (file.path != null && file.path !== '') {
    try {
      return await fs.promises.readFile(file.path);
    } catch {
      return null;
    }
  }
  return null;
}

async function emptyTextLineShape(
  files: UploadedFile[] | undefined
): Promise<PlainTextLineShape | Record<string, never>> {
  const file = files?.length === 1 ? files[0] : undefined;
  if (
    file == null ||
    uploadInputFormat(files) !== 'txt' ||
    file.size > READING_MAX_BYTES
  ) {
    return {};
  }
  const bytes = await readUploadBytes(file);
  if (bytes == null) {
    return {};
  }
  return plainTextLineShape(
    readableTextBytes(file.originalname, bytes).toString('utf8')
  );
}

function deckNameFromImageFilename(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '').trim();
  return base.length > 0 ? base : 'Photo deck';
}

function imageConversionErrorStatus(err: unknown): number | null {
  if (err instanceof Error) {
    const status = (err as Error & { status?: unknown }).status;
    if (typeof status === 'number') {
      return status;
    }
  }
  return null;
}

const CONVERSION_SETTINGS_FILENAME = 'conversion-settings.json';

// The most recent card fingerprints seeded into cross-deck dedup. Bounds both
// the query cost (covered by the ai_card_fingerprints owner+created_at index)
// and the worker payload; older duplicates fall out of the window rather than
// growing the seed unbounded for heavy users.
const AI_DEDUP_HISTORY_LIMIT = 5000;

function persistConversionSettings(workspaceDir: string, body: unknown): void {
  try {
    const entries = Object.entries(
      (body ?? {}) as Record<string, unknown>
    ).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    );
    fs.writeFileSync(
      path.join(workspaceDir, CONVERSION_SETTINGS_FILENAME),
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch (error) {
    console.warn('[UploadService] failed to persist conversion settings', {
      error: errorWithoutObjectIds(error),
    });
  }
}

function readPersistedCardOptionInput(
  workspaceDir: string
): Record<string, string> | null {
  const settingsPath = path.join(workspaceDir, CONVERSION_SETTINGS_FILENAME);
  try {
    if (!fs.existsSync(settingsPath)) {
      return null;
    }
    const parsed: unknown = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    );
  } catch (error) {
    console.warn('[UploadService] ignoring unreadable conversion settings', {
      error: errorWithoutObjectIds(error),
    });
    return null;
  }
}

function walkHtmlFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkHtmlFiles(full));
    } else if (isHTMLFile(entry.name) || isMarkdownFile(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

// Workspace-relative paths, not bare basenames: a restarted Claude job resolves
// each card's <img src> against this list, and a nested `folderA/image.png`
// referenced by its full path can only match when the folder survives. Dropping
// the folder here silently lost those images on the retry path (#4809).
export function walkMediaFiles(dir: string, root: string = dir): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMediaFiles(full, root));
    } else if (
      !isHTMLFile(entry.name) &&
      !isMarkdownFile(entry.name) &&
      !entry.name.endsWith('.apkg') &&
      entry.name !== CONVERSION_SETTINGS_FILENAME &&
      entry.name !== CONVERSION_FALLBACK_FILENAME &&
      entry.name !== 'guids.json'
    ) {
      results.push(path.relative(root, full).replaceAll('\\', '/'));
    }
  }
  return results;
}

export async function runClaudeRestartFiles(
  htmlFiles: string[],
  mediaFiles: string[],
  workspaceDir: string,
  fallbackNames: Set<string>,
  settings: CardOption | null,
  generateOptions: Parameters<typeof generateDeckInfo>[7],
  onProgress: (step: string) => Promise<void>
): Promise<{
  deckInfoArrays: DeckInfo[][];
  tripped: boolean;
  skippedFiles: AiFileFailure[];
  stoppedByProvider: boolean;
}> {
  const deckInfoArrays: DeckInfo[][] = [];
  const skipped: unknown[] = [];
  const skippedWarnings: string[] = [];
  let tripped = false;
  let providerRefusal: AiProviderStoppedError | null = null;
  let stoppedPartway = false;
  const tagWorkBudget = new TagWorkBudget();
  for (const htmlFile of htmlFiles) {
    const sourceFileName = path.relative(workspaceDir, htmlFile);
    if (providerRefusal != null) {
      skippedWarnings.push(
        aiFileFailedWarning(sourceFileName, 'provider_unavailable')
      );
      continue;
    }
    const content = await fs.promises.readFile(htmlFile, 'utf8');
    let fileStopped = false;
    const onStoppedByProvider = () => {
      fileStopped = true;
    };
    const options = matchesPdfImageFallback(
      htmlFile,
      workspaceDir,
      fallbackNames
    )
      ? {
          ...generateOptions,
          tagWorkBudget,
          onStoppedByProvider,
          pdfImageFallback: {
            mediaBaseDir: workspaceDir,
            attachPageImages: settings?.embedImages ?? true,
          },
        }
      : {
          ...generateOptions,
          tagWorkBudget,
          onStoppedByProvider,
          sourceFileName,
        };
    try {
      deckInfoArrays.push(
        await generateDeckInfo(
          content,
          mediaFiles,
          settings?.userInstructions,
          onProgress,
          settings?.cardStyle || undefined,
          settings?.cardSize,
          settings?.fieldMapping,
          options
        ).then((decks) => withDeckStyle(decks, settings ?? new CardOption({})))
      );
      if (fileStopped) {
        stoppedPartway = true;
        skippedWarnings.push(
          aiFileFailedWarning(sourceFileName, 'stopped_early')
        );
      }
    } catch (error) {
      if (error instanceof AiProviderStoppedError && htmlFiles.length > 1) {
        console.info(
          '[UploadService] Claude restart: chosen AI provider refused a file, keeping the other files'
        );
        providerRefusal = error;
        skippedWarnings.push(
          aiFileFailedWarning(sourceFileName, 'provider_unavailable')
        );
        continue;
      }
      if (error instanceof AiCreditsExhaustedError) {
        console.info(
          '[UploadService] Claude restart hit the credit guard mid-loop, shipping what was produced'
        );
        if (error instanceof AiCreditsTrippedWithSalvage) {
          deckInfoArrays.push(error.salvagedDecks);
        }
        tripped = true;
        break;
      }
      // A restart leaves out a file Claude made nothing from, as the upload
      // did, so the other files still ship.
      const reason = htmlFiles.length > 1 ? aiFileFailureReason(error) : null;
      if (reason == null) throw error;
      console.info('[UploadService] Claude restart left out a file', {
        reason,
      });
      skipped.push(error);
      skippedWarnings.push(
        aiFileFailedWarning(path.relative(workspaceDir, htmlFile), reason)
      );
    }
  }
  const madeCards = deckInfoArrays.some((decks) =>
    decks.some((deck) => deck.cards.length > 0)
  );
  if (skipped.length > 0 && !madeCards && !tripped) throw skipped[0];
  if (
    providerRefusal != null &&
    !madeCards &&
    !tripped &&
    deckInfoArrays.length === 0
  ) {
    throw providerRefusal;
  }
  return {
    deckInfoArrays,
    tripped,
    skippedFiles: aiFileFailures(skippedWarnings),
    stoppedByProvider: stoppedPartway || providerRefusal != null,
  };
}

// A restart of a PDF-image-fallback job re-reads the page images the original
// conversion rendered into the workspace. The 2h tmp reaper can remove those
// images while the workspace dir (and its restart-refreshed HTML) survives, so
// a dir-exists check alone lets the restart run straight into a guaranteed
// empty-content failure (#4172). Media surviving anywhere in the workspace is
// enough to let the restart try; the per-image truth is settled by the
// conversion itself.
function restartNeedsMissingPageImages(workspaceDir: string): boolean {
  if (loadPdfImageFallbackNames(workspaceDir).size === 0) return false;
  return walkMediaFiles(workspaceDir).length === 0;
}

function resolveAsyncFailureReason(err: unknown, jobId: string): string {
  if (err instanceof MonthlyLimitError) {
    return JSON.stringify(monthlyLimitRefusalBody(err));
  }
  // Everything else goes through the allowlist, which decides what a user is
  // allowed to read. Returning `message` here instead meant any library or
  // driver text reached the downloads page verbatim — a user was once shown an
  // Anthropic SDK error complete with a link to its GitHub repo.
  return jobFailureReasonFromError(err, jobId);
}

function userInputStateKind(err: unknown): string {
  if (isPageLimitError(err)) {
    return 'PdfPageLimit';
  }
  return err instanceof Error ? err.name : 'unknown';
}

function uploadFailureReason(err: unknown): string {
  if (
    err instanceof Error &&
    (err.name === 'AiCreditsExhaustedError' ||
      err.message.includes("You're out of AI credits"))
  ) {
    return 'ai_credits_exhausted';
  }
  if (err instanceof MonthlyLimitError) {
    return 'monthly_limit';
  }
  return jobFailureReasonCode(err);
}

const everyFile = () => true;

// The sync empty-deck answer reads its Word documents for the reading, so the
// log census leaves them out rather than running the Word child twice.
const notAWordDocument = (originalname: string) =>
  !/\.docx$/i.test(originalname);

function logNoPackageDiagnostics(
  uploadedFiles: UploadedFile[],
  censuses: (originalname: string) => boolean,
  owner: string
) {
  console.info('[no-package] Zero packages produced. File diagnostics:');
  const censusInputs: CensusLogInput[] = [];
  for (const file of uploadedFiles ?? []) {
    console.info(
      `  file=${logFileLabel(file.originalname)} mimetype=${file.mimetype} size=${file.size}`
    );
    try {
      const contents = file.path ? fs.readFileSync(file.path) : file.buffer;
      if (!contents) {
        console.info('  no file contents available for diagnostics');
        continue;
      }
      if (/\.zip$/i.test(file.originalname)) {
        // Raw zip bytes as a "snippet" are noise and the toggle heuristics
        // always read false on binary — the zip census below is the signal.
        console.info('  zip archive: entry census follows');
      } else {
        const head = contents.slice(0, 1000).toString('utf8');
        const hasDisplayContents = head.includes('display:contents');
        const hasToggleClass = head.includes('class="toggle"');
        const hasDetails = head.includes('<details');
        console.info(
          `  display:contents=${hasDisplayContents} .toggle=${hasToggleClass} <details=${hasDetails}`
        );
      }
      // Structural shape, not content — makes the zero-card class
      // reproducible from logs alone (#3966).
      if (
        censuses(file.originalname) &&
        censusInputs.length < READING_MAX_FILES
      ) {
        censusInputs.push({
          originalname: file.originalname,
          buffer: contents,
        });
      }
    } catch (readErr) {
      console.error(`  could not read file: ${readErr}`);
    }
  }
  // Fire and forget: the census may convert a DOCX in the conversion child
  // and must never delay the response.
  logUploadCensuses(censusInputs, owner).catch((err: unknown) => {
    console.warn('[census] the no-package census failed', {
      reason: err instanceof Error ? err.name : 'unknown',
    });
  });
}

function aiGiftOf(res: express.Response): AiGiftMode | null {
  const value: unknown = res.locals.aiGift;
  return value === 'fallback' || value === 'only' ? value : null;
}

function boughtCreditsOf(res: express.Response): boolean {
  return res.locals.boughtCredits === true;
}

function creditFundingOf(res: express.Response): UploadCreditFunding {
  return { aiGift: aiGiftOf(res), boughtCredits: boughtCreditsOf(res) };
}

// An upload paid with credits is a free account's: what is left of the month
// caps the cards Claude did not make, while the cards made with credits go
// uncounted.
function creditPaidCardLimitOf(res: express.Response): number | null {
  const value: unknown = res.locals.creditPaidCardLimit;
  return typeof value === 'number' ? value : null;
}

function creditsCanConvert(res: express.Response): boolean {
  return (
    paidWithCredits(creditFundingOf(res)) && creditPaidCardLimitOf(res) != null
  );
}

// 'bought-busy': an account paying with bought credits whose other conversion
// holds the marker; its credits are not spent, so it gets its own notice.
type CreditStop = 'spent' | 'busy' | 'bought-busy';

function creditStopOf(res: express.Response): CreditStop | null {
  const value: unknown = res.locals.creditStop;
  return value === 'spent' || value === 'busy' || value === 'bought-busy'
    ? value
    : null;
}

function creditStopWarning(stop: CreditStop): string {
  if (stop === 'busy') return AI_GIFT_BUSY_WARNING_CODE;
  if (stop === 'bought-busy') return AI_CREDITS_BUSY_WARNING_CODE;
  return AI_CREDITS_EXHAUSTED_WARNING_CODE;
}

function creditMarkerOf(res: express.Response): CreditMarker | null {
  const value = res.locals.creditMarker as CreditMarker | null | undefined;
  return value ?? null;
}

// The async job takes over releasing the marker once it starts; until then
// handleUpload releases it on every way out, early returns and errors alike.
function handOffCreditMarker(res: express.Response): CreditMarker | null {
  const marker = creditMarkerOf(res);
  res.locals.creditMarker = null;
  return marker;
}

// An image goes to Photo to Deck and a deck, AnkiApp export, mind map, Kindle
// clippings or epub to its own converter, none of which draws on the gift, so
// those uploads take no gift marker. A zip's contents are known only after
// extraction, so a zip still takes it.
function mayReachClaude(files: UploadedFile[]): boolean {
  if (isImageOnlyUpload(files)) return false;
  return !files.every((file) => routedAwayFromClaude(file.originalname));
}

function documentUploadMayCallAi(
  files: UploadedFile[],
  settings: CardOption,
  paying: boolean
): boolean {
  if (isImageOnlyUpload(files)) return false;
  if (settings.claudeAIFlashcards && mayReachClaude(files)) return true;
  return (
    paying &&
    settings.imageQuizHtmlToAnki &&
    files.some(
      (file) => Boolean(isImageFile(file.originalname)) || mayBeArchive(file)
    )
  );
}

function documentNeedsChatAgreement(
  aiProvider: string,
  consentedProvider: CardModelProviderId | null
): boolean {
  return aiProvider !== 'anthropic' && aiProvider !== consentedProvider;
}

// The upload card's convert step sends its switch's value with this field.
// Only such a request may make a first gift grant; the stored options never
// carry it, so it is read from the request before they are merged in.
export const GIFT_SWITCH_FIELD = 'ai-gift-switch';

function sentGiftSwitchChoice(body: unknown): boolean {
  if (body == null || typeof body !== 'object') return false;
  return (body as Record<string, unknown>)[GIFT_SWITCH_FIELD] === 'true';
}

async function aiProviderRefusalOf(
  subject: AiProviderSubject
): Promise<AiProviderUnavailableError | null> {
  try {
    await assertAiProviderChoiceBuilt(subject);
    return null;
  } catch (error) {
    if (error instanceof AiProviderUnavailableError) return error;
    throw error;
  }
}

function onceAsync<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= read();
    return pending;
  };
}

function positiveId(owner: unknown): number | null {
  const id = Number(owner);
  return owner != null && Number.isFinite(id) && id > 0 ? id : null;
}

// Cards made with credits (the gift or bought credits, with no plan) are paid
// for by the credits, not by the free monthly cards, so a job admitted on
// credits counts only the stored cards Claude did not make. Those still meet
// the limit, so a small Claude file cannot carry a large non-Claude one past
// it.
function cardsCountedTowardMonth(
  admittedOnCredits: boolean,
  decks: readonly DeckToStore[]
): number {
  return admittedOnCredits ? cardsNotMadeByClaude(decks) : cardsIn(decks);
}

interface RestartedJob {
  id: number;
  object_id: string;
}

function noteCardsLeftUncounted(
  job: number | null,
  decks: readonly DeckToStore[],
  counted: number,
  funding: UploadCreditFunding
): void {
  const claudeCards = cardsIn(decks) - counted;
  if (claudeCards <= 0) return;
  if (funding.boughtCredits === true) {
    console.info(
      '[ai-credits] cards made with bought credits left out of the monthly count',
      { job, claudeCards, giftFirst: funding.aiGift === 'only' }
    );
    return;
  }
  console.info(
    '[ai-gift] cards made with gift credits left out of the monthly count',
    { job, claudeCards }
  );
}

function partialJobReason(
  stop: 'took_too_long' | 'stopped' | null
): 'took_too_long' | 'stopped_early' | 'credits_ran_out' {
  if (stop === 'took_too_long') return 'took_too_long';
  if (stop === 'stopped') return 'stopped_early';
  return 'credits_ran_out';
}

function creditContextOf(res: express.Response): {
  aiGift?: AiGiftMode;
  boughtCredits?: true;
  cardLimit?: number;
} {
  const aiGift = aiGiftOf(res);
  const bought = boughtCreditsOf(res);
  const limit = creditPaidCardLimitOf(res);
  return {
    ...(aiGift == null ? {} : { aiGift }),
    ...(bought ? { boughtCredits: true } : {}),
    ...(paidWithCredits({ aiGift, boughtCredits: bought }) && limit != null
      ? { cardLimit: limit }
      : {}),
  };
}

class UploadService {
  private readonly inFlightConversions = new Set<string>();
  private readonly holdRateLimiter: InMemoryRateLimiter;
  private readonly aiPreviewRateLimiter: AiPreviewRateLimiter;

  getUploadsByOwner(owner: number) {
    return this.uploadRepository.getUploadsByOwner(owner);
  }

  constructor(
    private readonly uploadRepository: IUploadRepository,
    private readonly jobRepository: JobRepository,
    private readonly usersRepository: UsersRepository,
    private readonly settingsRepository: ISettingsRepository,
    private readonly conversionOutputStatsRepository: IConversionOutputStatsRepository,
    private readonly parsePathSignatureRepository: IParsePathSignatureRepository,
    private readonly conversionRuleScoresRepository: IConversionRuleScoresRepository,
    private readonly cardGuidLedgerRepository: ICardGuidLedgerRepository,
    private readonly aiCardFingerprintRepository: IAiCardFingerprintRepository,
    private readonly photoToFlashcardsUseCase: PhotoToFlashcardsUseCase,
    private readonly aiRequestCostReader: IAiRequestCostReader,
    private readonly heldDeckRepository: IHeldDeckRepository,
    holdRateLimiter?: InMemoryRateLimiter,
    private readonly aiGiftReaders: () => UploadGiftModeDeps = getAiGiftReaders
  ) {
    this.holdRateLimiter =
      holdRateLimiter ??
      new InMemoryRateLimiter({
        windowMs: HELD_DECK_IP_WINDOW_MS,
        perKeyMax: HELD_DECK_PER_IP_MAX,
        globalMax: HELD_DECK_GLOBAL_MAX,
      });
    this.aiPreviewRateLimiter = new AiPreviewRateLimiter();
  }

  private async resolveSyncCreditsUsed(
    userId: number | null,
    requestId: string | undefined,
    since: Date
  ): Promise<number> {
    if (userId == null || requestId == null) return 0;
    try {
      const cost = await this.aiRequestCostReader.costByRequestId(
        userId,
        requestId,
        since
      );
      return Math.max(0, Math.round(cost / CREDIT_UNIT_USD));
    } catch (error) {
      console.error('[UploadService] AI credit usage lookup failed', error);
      return 0;
    }
  }

  // Every conversion is scored, not just fallbacks — without the baseline there
  // is nothing to compare a rescued deck against. Fire and forget: a metrics
  // write must never fail a conversion the user is waiting on.
  // The entry point, not the engine. resolveUploadSource already distinguishes
  // web/app/dropbox/google_drive from the request; the MCP caller is only
  // visible on res.locals, so it is checked before the request-derived sources.
  private resolveScoreSource(
    req: express.Request,
    res: express.Response
  ): ConversionScoreSource {
    if (res.locals.mcp_auth === true) return 'mcp';
    return this.resolveUploadSource(req) as ConversionScoreSource;
  }

  private recordDeckScores(
    packages: {
      parsePath?: string;
      engine?: ConversionEngine;
      score?: DeckScore;
      inducedRule?: InducedRescue;
    }[],
    owner: number | null,
    source: ConversionScoreSource,
    inputFormat: string
  ): void {
    for (const pkg of packages) {
      if (pkg.score == null) continue;
      const induced = pkg.inducedRule;
      // A rejected rescue records the candidate the induction actually judged,
      // not the empty deck that ships; a shipped rescue records the real
      // shipped deck (pkg.score).
      const score =
        induced?.outcome === 'rescue_rejected' && induced.score != null
          ? induced.score
          : pkg.score;
      this.conversionRuleScoresRepository
        .record({
          owner,
          source,
          engine: pkg.engine ?? 'parser',
          inputFormat,
          rule: induced?.rule ?? pkg.parsePath ?? 'unknown',
          wasFallback: induced != null || pkg.parsePath === 'unclassified',
          outcome:
            induced?.outcome ??
            (pkg.score.cardCount > 0 ? 'shipped' : 'no_cards'),
          score,
        })
        .catch((error) =>
          console.error(
            '[UploadService] failed to record conversion rule score',
            error
          )
        );
    }
  }

  private async loadKnownGuids(
    ownerId: number | null
  ): Promise<KnownGuids | undefined> {
    if (ownerId == null) {
      return undefined;
    }
    try {
      return await this.cardGuidLedgerRepository.getAllForOwner(ownerId);
    } catch (error) {
      console.warn('[UploadService] card guid ledger read failed', error);
      return undefined;
    }
  }

  private async loadUploadIdentityLedger(
    ownerId: number | null
  ): Promise<UploadIdentityContext | undefined> {
    if (ownerId == null) {
      return undefined;
    }
    try {
      const rows =
        await this.cardGuidLedgerRepository.getUploadIdentityForOwner(ownerId);
      return { owner: ownerId, ledger: buildUploadIdentityLedger(rows) };
    } catch (error) {
      console.warn('[UploadService] upload identity ledger read failed', error);
      return undefined;
    }
  }

  private recordUploadIdentityMetric(
    packages: { uploadIdentityStats?: UploadIdentityStats }[],
    ownerId: number | null
  ): void {
    if (ownerId == null) {
      return;
    }
    const withStats = packages.filter((p) => p.uploadIdentityStats != null);
    if (withStats.length === 0) {
      return;
    }
    const totals = withStats.reduce(
      (acc, p) => ({
        replayed: acc.replayed + (p.uploadIdentityStats?.replayed ?? 0),
        issued: acc.issued + (p.uploadIdentityStats?.issued ?? 0),
        guarded: acc.guarded + (p.uploadIdentityStats?.guarded ?? 0),
      }),
      { replayed: 0, issued: 0, guarded: 0 }
    );
    track('upload_identity_replayed', {
      userId: ownerId,
      props: totals,
    });
  }

  // What an upload that asked for Claude cards may do with the gift. Any
  // conversion that may draw on the gift takes the account's gift marker
  // first, with no await between the check and the take. A gift-only upload
  // converts on the gift whatever the month's card count, once it holds the
  // marker; otherwise it takes the standard free path, with the out-of-credits
  // notice when the gift is spent and the busy notice when another conversion
  // holds the marker. A paying account whose
  // plan is spent draws on the gift only while it holds the marker; without
  // it the upload behaves as it does with no credits left. An account with no
  // plan and no grant yet makes its grant here, once it holds the marker, and
  // only for a web upload whose Claude choice came from the upload card's
  // switch (networkHash is null otherwise): every other request with no grant
  // converts exactly as it did before the card existed.
  private async giftForUpload(
    owner: unknown,
    paying: boolean,
    networkHash: (() => string) | null
  ): Promise<{
    aiGift: AiGiftMode | null;
    creditPaidCardLimit: number | null;
    creditStop: CreditStop | null;
    creditMarker: CreditMarker | null;
  }> {
    const none = {
      aiGift: null,
      creditPaidCardLimit: null,
      creditStop: null,
      creditMarker: null,
    };
    const userId = positiveId(owner);
    const gift = await uploadAiGiftMode(userId, paying, this.aiGiftReaders);
    if (gift == null || userId == null) return none;
    if (gift === 'spent') return { ...none, creditStop: 'spent' };
    if (gift === 'start' && networkHash == null) return none;
    if (gift === 'fallback') {
      const marker = takeCreditMarker(userId);
      return marker == null
        ? none
        : { ...none, aiGift: 'fallback', creditMarker: marker };
    }
    const remaining = await this.remainingMonthlyCards(String(userId));
    const marker = takeCreditMarker(userId);
    if (marker == null) return { ...none, creditStop: 'busy' };
    if (
      gift === 'start' &&
      networkHash != null &&
      !(await this.startGiftGrant(userId, networkHash))
    ) {
      releaseCreditMarker(marker);
      return none;
    }
    return {
      aiGift: 'only',
      creditPaidCardLimit: remaining,
      creditStop: null,
      creditMarker: marker,
    };
  }

  // What pays for an upload that asked for Claude cards. A paying account and
  // every gift answer are the gift's own (giftForUpload). An account with no
  // plan on the gift also carries bought credits while they cover a whole
  // hold, which the guard reaches only once the gift's recorded balance is
  // spent. An account with no plan the gift does not pay for converts on
  // bought credits while they cover a whole hold, taking the same account
  // marker; without it the upload builds with the standard parser and carries
  // the busy notice. A failed read means no bought credits, never an unmetered
  // call.
  private async creditsForUpload(
    owner: unknown,
    paying: boolean,
    networkHash: (() => string) | null
  ): Promise<
    Awaited<ReturnType<UploadService['giftForUpload']>> & {
      boughtCredits: boolean;
    }
  > {
    const gift = await this.giftForUpload(owner, paying, networkHash);
    if (paying || gift.creditStop === 'busy') {
      return { ...gift, boughtCredits: false };
    }
    const userId = positiveId(owner);
    if (userId == null) {
      return { ...gift, boughtCredits: false };
    }
    if (gift.aiGift === 'only') {
      return { ...gift, boughtCredits: await this.boughtCreditsPay(userId) };
    }
    if (!(await this.boughtCreditsPay(userId))) {
      return { ...gift, boughtCredits: false };
    }
    const remaining = await this.remainingMonthlyCards(String(userId));
    const marker = takeCreditMarker(userId);
    if (marker == null) {
      return { ...gift, creditStop: 'bought-busy', boughtCredits: false };
    }
    return {
      aiGift: null,
      creditPaidCardLimit: remaining,
      creditStop: null,
      creditMarker: marker,
      boughtCredits: true,
    };
  }

  // The grant is made under the advisory lock, which checks the total and the
  // per-network limit again; a refusal, a network that cannot be hashed or a
  // failed write leaves the upload on the free path, as an account without
  // the gift.
  private async startGiftGrant(
    userId: number,
    networkHash: () => string
  ): Promise<boolean> {
    try {
      const readers = this.aiGiftReaders();
      const started = await readers.startGrant(
        userId,
        networkHash(),
        readers.now()
      );
      if (started == null) return false;
      if (started.created) {
        track('ai_gift_claimed', {
          userId,
          props: withServerMarker({
            gift_id: started.grant.id,
            credits: started.grant.credits,
            trigger: 'upload',
          }),
        });
      }
      return true;
    } catch (error) {
      console.error('[ai-gift] grant start failed', error);
      return false;
    }
  }

  private async remainingMonthlyCards(owner: string): Promise<number> {
    return cardAllowanceFor(await this.usersRepository.getCardUsage(owner))
      .remaining;
  }

  private async loadExistingCardFingerprints(
    ownerId: number | null,
    settings: CardOption,
    paying: boolean
  ): Promise<string[] | undefined> {
    if (ownerId == null || !paying || !settings.claudeAIFlashcards) {
      return undefined;
    }
    try {
      return await this.aiCardFingerprintRepository.getRecentForOwner(
        ownerId,
        AI_DEDUP_HISTORY_LIMIT
      );
    } catch (error) {
      console.warn('[UploadService] ai card fingerprint read failed', error);
      return undefined;
    }
  }

  private recordCardFingerprints(
    ownerId: number | null,
    fingerprints: string[] | undefined
  ): void {
    if (ownerId == null || fingerprints == null || fingerprints.length === 0) {
      return;
    }
    this.aiCardFingerprintRepository
      .record(ownerId, fingerprints)
      .catch((error) => {
        console.warn('[UploadService] ai card fingerprint write failed', error);
      });
  }

  private recordIssuedGuids(
    packages: { guidEntries?: IssuedCardGuid[] }[],
    ownerId: number | null,
    settings: CardOption
  ): void {
    if (ownerId == null) {
      return;
    }
    const entries = packages.flatMap((p) => p.guidEntries ?? []);
    const uploadIdentityEntries = entries.filter((entry) =>
      entry.blockId.startsWith(UPLOAD_IDENTITY_PREFIX)
    );
    const notionEntries = entries.filter(
      (entry) => !entry.blockId.startsWith(UPLOAD_IDENTITY_PREFIX)
    );
    this.writeNotionGuidEntries(notionEntries, ownerId, settings);
    this.writeUploadIdentityEntries(uploadIdentityEntries, ownerId);
  }

  private writeNotionGuidEntries(
    entries: IssuedCardGuid[],
    ownerId: number,
    settings: CardOption
  ): void {
    if (entries.length === 0) {
      return;
    }
    const rekey = settings.blockIdIdentity;
    const write = rekey
      ? this.cardGuidLedgerRepository.reissue(ownerId, entries).then(() => {
          console.info(
            `[guid-ledger] re-keyed ${entries.length} rows to block-id identity for owner ${ownerId}`
          );
        })
      : this.cardGuidLedgerRepository.record(ownerId, entries);
    write.catch((error) => {
      console.warn('[UploadService] card guid ledger write failed', error);
    });
  }

  // Upload identity rows always merge: a replayed card carries its latest
  // fingerprint and file hash so the ambiguity guard never judges against a
  // stale row.
  private writeUploadIdentityEntries(
    entries: IssuedCardGuid[],
    ownerId: number
  ): void {
    if (entries.length === 0) {
      return;
    }
    this.cardGuidLedgerRepository.reissue(ownerId, entries).catch((error) => {
      console.warn(
        '[UploadService] upload identity ledger write failed',
        error
      );
    });
  }

  private recordConversionOutput(
    packages: {
      cardCount?: number;
      emptyBackCount?: number;
      parsePath?: string;
      engine?: ConversionEngine;
      score?: DeckScore;
    }[],
    owner?: number | null,
    source?: ConversionScoreSource,
    inputFormat?: string
  ): void {
    const cards = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
    const emptyBack = packages.reduce(
      (sum, p) => sum + (p.emptyBackCount ?? 0),
      0
    );
    this.conversionOutputStatsRepository
      .record('upload', { decks: packages.length, cards, emptyBack })
      .catch((error) =>
        console.error(
          '[UploadService] failed to record conversion output stats',
          error
        )
      );
    const parsePaths = packages
      .map((p) => p.parsePath)
      .filter((p): p is string => typeof p === 'string');
    if (parsePaths.length > 0) {
      this.parsePathSignatureRepository
        .record(parsePaths)
        .catch((error) =>
          console.error(
            '[UploadService] failed to record parse path signatures',
            error
          )
        );
    }
  }

  async restartClaudeJob(req: express.Request, res: express.Response) {
    const owner = String(getOwner(res));
    const { jobId } = req.params;
    const job = await this.jobRepository.findJobById(jobId, owner);

    if (!job) {
      res.status(404).json({ error: 'Job not found' });
      return;
    }

    const workspaceDir = path.join(
      process.env.WORKSPACE_BASE as string,
      job.object_id
    );
    if (
      !fs.existsSync(workspaceDir) ||
      restartNeedsMissingPageImages(workspaceDir)
    ) {
      res.status(409).json({
        error: 'Workspace files are no longer available',
        code: 'workspace_gone',
      });
      return;
    }
    // A first run refused before any page was read (a PDF over the page
    // limit) leaves only the upload, which a restart cannot convert; claiming
    // the job would replace the reason it failed with a generic one.
    if (walkHtmlFiles(workspaceDir).length === 0) {
      res.status(409).json({
        error:
          'This file stopped before any pages were read, so there is nothing to restart. Upload it again.',
        code: 'nothing_to_restart',
      });
      return;
    }
    const saved = readPersistedCardOptionInput(workspaceDir);
    if (job.type !== 'claude' || saved?.['claude-ai-flashcards'] === 'false') {
      res.status(409).json({
        error:
          'This file was not converted with AI, so there is nothing to restart. Upload it again.',
        code: 'nothing_to_restart',
      });
      return;
    }

    // A restart that may draw on the gift takes the account's gift marker
    // before the job is claimed, so a refused restart leaves the job as it was.
    const paying = isPaying(res.locals);
    const restartUserId = positiveId(owner);
    const providerRefusal = await aiProviderRefusalOf(
      uploadAiSubjectOf(restartUserId, saved?.[AGREED_AI_PROVIDER_FIELD])
    );
    if (providerRefusal != null) {
      res.status(409).json({
        code: providerRefusal.code,
        message: providerRefusal.message,
      });
      return;
    }
    const restartGift = await restartAiGiftMode(
      restartUserId,
      paying,
      this.aiGiftReaders
    );
    const restartBought = await this.restartOnBoughtCredits(
      restartUserId,
      paying
    );
    const mayDrawOnGift = restartGift != null && restartGift !== 'off';
    const mayDrawOnCredits = mayDrawOnGift || restartBought;
    const creditMarker =
      mayDrawOnCredits && restartUserId != null
        ? takeCreditMarker(restartUserId)
        : null;
    if (mayDrawOnCredits && creditMarker == null) {
      res.status(409).json(
        mayDrawOnGift
          ? {
              error: AI_GIFT_BUSY_WARNING_TEXT,
              code: AI_GIFT_BUSY_WARNING_CODE,
            }
          : {
              error: AI_CREDITS_BUSY_WARNING_TEXT,
              code: AI_CREDITS_BUSY_WARNING_CODE,
            }
      );
      return;
    }

    let claimed: Awaited<ReturnType<JobRepository['restartJob']>>;
    try {
      claimed = await this.jobRepository.restartJob(job.object_id, owner);
    } catch (error) {
      releaseCreditMarker(creditMarker);
      throw error;
    }
    if (claimed == null) {
      releaseCreditMarker(creditMarker);
      res.status(409).json({
        error: 'This job is already running',
        code: 'already_running',
      });
      return;
    }

    const releaseRestartHold = () => {
      releaseCreditMarker(creditMarker);
      // A restart that stopped without reading the flag (nothing built, an
      // error) must not tell the account's next restart it took too long.
      takeCreditPaidStop(restartUserId);
    };
    runInProcessJob(
      {
        objectId: job.object_id,
        jobRowId: job.id,
        owner,
        statusAtShutdown: 'interrupted',
        reasonAtShutdown: WORKER_INTERRUPTED_REASON,
      },
      () =>
        this.runClaudeRestart(
          job,
          owner,
          {
            dir: workspaceDir,
            settings: saved == null ? null : new CardOption(saved),
          },
          paying,
          { gift: restartGift, boughtCredits: restartBought },
          res.locals.requestId,
          async (step) => {
            await this.jobRepository.updateJobStatus(
              job.object_id,
              owner,
              step
            );
          }
        )
    ).then(releaseRestartHold, (err: unknown) => {
      // Only the write is tracked: shutdown waits for it, not for a restart
      // still running, which failInProcessJobs ends.
      trackJobOutcome(
        this.recordRestartEnd(job, owner, err).finally(releaseRestartHold)
      );
    });

    res.status(202).json({ jobId: job.object_id });
  }

  private async recordRestartEnd(
    restarted: RestartedJob,
    owner: string,
    err: unknown
  ): Promise<void> {
    const objectId = restarted.object_id;
    if (isWorkerTerminationError(err)) {
      console.info('[UploadService] restart interrupted by pool drain', {
        job: restarted.id,
      });
      await this.jobRepository.updateJobStatus(
        objectId,
        owner,
        'interrupted',
        WORKER_INTERRUPTED_REASON
      );
      return;
    }
    await this.jobRepository.updateJobStatus(
      objectId,
      owner,
      'failed',
      resolveAsyncFailureReason(err, objectId)
    );
  }

  // A restart of an account with no plan draws on bought credits while they
  // cover a whole hold (after the gift, when it holds one), read with the
  // guard's own fail-closed read.
  private async restartOnBoughtCredits(
    userId: number | null,
    paying: boolean
  ): Promise<boolean> {
    if (paying || userId == null) return false;
    return this.boughtCreditsPay(userId);
  }

  // The guard's read fails closed for bought credits on every error.
  private async boughtCreditsPay(userId: number): Promise<boolean> {
    const status = await readAiBudgetStatus({ userId, boughtCredits: true });
    return !status.exhausted;
  }

  private async checkMonthlyCardLimit(
    owner: string,
    totalCards: number,
    paying: boolean
  ): Promise<void> {
    await new CheckMonthlyCardLimitUseCase(this.usersRepository).execute({
      userId: owner,
      candidateCardCount: totalCards,
      isPaying: paying,
    });
  }

  private async promoteClaudeJobToUpload(
    objectId: string,
    owner: string,
    decks: readonly DeckToStore[],
    cardsCounted: number,
    source: UploadSource | null = null,
    skippedAiFiles: AiFileFailure[] = []
  ): Promise<void> {
    if (decks.length === 0) {
      throw new Error('No APKG file found in workspace');
    }
    await this.jobRepository.updateJobStatus(
      objectId,
      owner,
      'step3_building_deck',
      ''
    );
    const storage = new StorageHandler();
    const storedKeys: string[] = [];
    const rowKeys: string[] = [];
    try {
      for (const [index, deck] of decks.entries()) {
        const keyName =
          decks.length === 1 ? objectId : `${objectId}-${index + 1}`;
        const key = storage.uniqify(keyName, owner, 200, 'apkg');
        await storage.uploadFile(
          key,
          await fs.promises.readFile(deck.apkgPath)
        );
        storedKeys.push(key);
      }
      for (const [index, deck] of decks.entries()) {
        await this.uploadRepository.update(
          Number(owner),
          path.basename(deck.apkgPath),
          storedKeys[index],
          FileSizeInMegaBytes(deck.apkgPath),
          source,
          { skippedAiFiles: index === 0 ? skippedAiFiles : [] }
        );
        rowKeys.push(storedKeys[index]);
      }
    } catch (error) {
      await this.discardPartialPromotion(owner, storage, storedKeys, rowKeys);
      throw error;
    }
    await this.usersRepository.incrementCardUsage(Number(owner), cardsCounted);
    const job = await this.jobRepository.findJobById(objectId, owner);
    if (decks.length > 1) {
      console.info('[UploadService] async job stored several decks', {
        job: job?.id ?? null,
        decks: decks.length,
      });
    }
    if (job) {
      await this.jobRepository.deleteJob(String(job.id), owner);
    }
  }

  // A row that could not be removed keeps its object, so My decks never lists
  // a deck whose file is gone.
  private async discardPartialPromotion(
    owner: string,
    storage: StorageHandler,
    storedKeys: string[],
    rowKeys: string[]
  ): Promise<void> {
    for (const key of storedKeys) {
      if (rowKeys.includes(key)) {
        const rowRemoved = await this.uploadRepository
          .deleteUpload(Number(owner), key)
          .then(() => true)
          .catch((error: unknown) => {
            console.error('[UploadService] could not drop a partial deck row', {
              name: error instanceof Error ? error.name : 'unknown',
            });
            return false;
          });
        if (!rowRemoved) continue;
      }
      await storage.delete(key);
    }
  }

  private async runClaudeRestart(
    restarted: RestartedJob,
    owner: string,
    workspace: { dir: string; settings: CardOption | null },
    paying: boolean,
    credits: { gift: RestartGift | null; boughtCredits: boolean },
    requestId: string | undefined,
    onProgress: (step: string) => Promise<void>
  ) {
    const { dir: workspaceDir, settings } = workspace;
    const objectId = restarted.object_id;
    const restartGift = credits.gift;
    const aiGift = restartGift === 'off' ? 'only' : restartGift;
    const boughtCredits = credits.boughtCredits;
    const htmlFiles = walkHtmlFiles(workspaceDir);
    const mediaFiles = walkMediaFiles(workspaceDir);

    if (htmlFiles.length === 0) {
      throw new Error('No HTML files found in workspace');
    }

    if (settings != null && settings.n2aBasic == null) {
      await this.settingsRepository.attachCustomTemplates(owner, settings);
    }
    const fallbackNames = loadPdfImageFallbackNames(workspaceDir);
    const ownerNumeric = Number(owner);
    const userId =
      Number.isFinite(ownerNumeric) && ownerNumeric > 0 ? ownerNumeric : null;

    // This deferred Claude stage has no standard-parser fallback. Pre-check the
    // balance so it stops cleanly at zero; if a later file trips the always-on
    // per-call guard, stop issuing calls and ship the files already produced
    // rather than failing the whole job.
    const preCheck = await getAiBudgetStatus({
      userId,
      aiGift,
      ...(boughtCredits ? { boughtCredits: true } : {}),
    });
    if (preCheck.exhausted) {
      throw new AiCreditsExhaustedError();
    }

    const generateOptions = {
      isPaying: paying,
      userId,
      agreedAiProvider: settings?.agreedAiProvider,
      aiGift,
      boughtCredits,
      requestId,
      comprehensive: settings?.aiComprehensive,
      conversionResultCache: getConversionResultCache(),
    };

    const { deckInfoArrays, tripped, skippedFiles, stoppedByProvider } =
      await runCancellableConversion(
        {
          jobRowId: restarted.id,
          cancelled: async () =>
            (await this.jobRepository.findJobById(objectId, owner)) == null,
        },
        () =>
          runClaudeRestartFiles(
            htmlFiles,
            mediaFiles,
            workspaceDir,
            fallbackNames,
            settings,
            generateOptions,
            onProgress
          )
      );

    const deckInfo = withUserNoteTypes(
      deckInfoArrays.flat().filter((d) => d.cards.length > 0),
      settings ?? new CardOption({})
    );
    const cancelled = await this.jobWasCancelled(objectId, owner, restarted.id);
    if (cancelled && deckInfo.length === 0) {
      console.info('[UploadService] cancelled job ended with nothing kept', {
        job: restarted.id,
      });
      return;
    }
    if (deckInfo.length === 0) {
      throw tripped
        ? new AiCreditsExhaustedError()
        : new Error('No packages produced');
    }

    const deckName = deckInfo[0].name;
    const exporter = new CustomExporter(deckName, workspaceDir);
    exporter.configure(deckInfo as unknown as Deck[], { isFree: !paying });
    await exporter.save();
    const decks = await decksToStore(objectId, workspaceDir, [
      {
        apkgPath: exporter.savedApkgPath ?? undefined,
        cardCount: deckInfo.reduce((sum, d) => sum + d.cards.length, 0),
        engine: 'claude',
      },
    ]);
    const funding = {
      aiGift: restartGift === 'only' ? restartGift : null,
      boughtCredits,
    };
    const counted = cardsCountedTowardMonth(paidWithCredits(funding), decks);

    await this.checkMonthlyCardLimit(owner, counted, paying);
    noteCardsLeftUncounted(restarted.id, decks, counted, funding);
    if (cancelled) {
      await this.promoteClaudeJobToUpload(objectId, owner, decks, counted);
      console.info('[UploadService] cancelled job kept the cards Claude made', {
        job: restarted.id,
        decks: decks.length,
        cards: cardsIn(decks),
      });
      return;
    }
    // Credits with no plan ran out part-way: My decks says the deck covers
    // only part, as the first run does.
    const partOfJob =
      tripped && paidWithCredits({ aiGift, boughtCredits })
        ? [
            {
              name: deckName,
              reason: partialJobReason(takeCreditPaidStop(userId)),
            },
          ]
        : [];
    if (stoppedByProvider) {
      console.info(
        '[UploadService] Claude restart: chosen AI provider stopped partway, shipping produced cards',
        { job: restarted.id }
      );
    }
    await this.promoteClaudeJobToUpload(objectId, owner, decks, counted, null, [
      ...skippedFiles,
      ...partOfJob,
    ]);
  }

  /**
   * A signed-in sync upload used to exist only as the response body: when the
   * client's body read failed the built deck was gone and the only recourse
   * was a full re-upload (#4271). Persist it the way the async path does so
   * the response can carry a key the client falls back to. A failed persist
   * never fails a conversion that already succeeded — the stream still goes
   * out, just without a recovery key.
   */
  private async persistSyncDeck(
    owner: string,
    filename: string,
    apkg: Buffer,
    source: UploadSource | null,
    requestId: string | undefined,
    conversionMeta: UploadConversionMeta = {
      droppedImageCount: 0,
      imageDropReason: null,
    }
  ): Promise<string | null> {
    try {
      const storage = new StorageHandler();
      const key = storage.uniqify(
        requestId ?? randomUUID(),
        owner,
        200,
        'apkg'
      );
      await storage.uploadFile(key, apkg);
      await this.uploadRepository.update(
        Number(owner),
        filename,
        key,
        BytesToMegaBytes(apkg.byteLength),
        source,
        conversionMeta
      );
      return key;
    } catch (error) {
      console.error('[UploadService] could not persist the sync deck', error);
      return null;
    }
  }

  private async discardSavedSyncDeck(
    owner: string,
    key: string
  ): Promise<void> {
    try {
      await new StorageHandler().delete(key);
      await this.uploadRepository.deleteUpload(Number(owner), key);
    } catch (error) {
      console.error('[UploadService] could not remove an unsent deck', error);
    }
  }

  saveRecoveredDeck(
    owner: string,
    deckName: string,
    apkg: Buffer,
    requestId: string | undefined
  ): Promise<string | null> {
    return this.persistSyncDeck(owner, deckName, apkg, null, requestId);
  }

  /**
   * An anonymous deck has no My Decks row to fall back on, so a dropped
   * response used to lose it (#4651). Keep a copy the uploading browser can
   * fetch again for a day. Like persistSyncDeck, a failure here never fails
   * the conversion, and nothing about the visitor or the key is logged.
   */
  private async storeAnonymousRecoveryCopy(
    req: express.Request,
    apkg: Buffer
  ): Promise<void> {
    const anonId = this.resolveAnonId(req);
    const token = readRecoveryToken(req.headers ?? {});
    if (anonId == null || token == null) {
      return;
    }
    try {
      await new StorageHandler().uploadFile(
        anonRecoveryKey(anonId, token),
        apkg
      );
    } catch {
      console.error(
        '[UploadService] could not store the anonymous recovery copy'
      );
    }
  }

  async deleteUpload(owner: number, key: string) {
    const upload = await this.uploadRepository.findByKey(owner, key);
    if (upload == null) return;
    await this.uploadRepository.deleteUpload(owner, key);
    await new StorageHandler().delete(key);
    if (upload.object_id) {
      await this.jobRepository.deleteJobByObjectId(
        upload.object_id,
        String(owner)
      );
    }
  }

  async handleUpload(req: express.Request, res: express.Response) {
    try {
      return await this.convertUpload(req, res);
    } finally {
      releaseCreditMarker(handOffCreditMarker(res));
    }
  }

  private async convertUpload(req: express.Request, res: express.Response) {
    const sentAiProvider = takeAgreedAiProvider(req.body);
    try {
      const validationError = getUploadValidationError(
        req.files as UploadedFile[]
      );
      if (validationError) {
        res.status(400).contentType('text/plain').send(validationError.message);
        return;
      }

      const owner = getOwner(res);
      const giftChoiceFromCard =
        this.uploadEntry(req, res) === 'web' && sentGiftSwitchChoice(req.body);
      const aiProvider = await this.uploadAiProvider(
        req,
        res,
        positiveId(owner),
        sentAiProvider
      );
      const storedCardOptions =
        owner == null
          ? null
          : await this.usersRepository.getCardOptions(String(owner));
      const providerRefusal = onceAsync(() =>
        aiProviderRefusalOf(uploadAiSubjectOf(positiveId(owner), aiProvider))
      );
      const cardOptions = {
        ...UploadService.mergedCardOptionInput(
          owner,
          storedCardOptions,
          req.body
        ),
        [AGREED_AI_PROVIDER_FIELD]: aiProvider,
      };
      const aiNotAgreed = await agreedToAnotherAiProvider(
        aiProvider,
        aiProviderSubjectOf(positiveId(owner))
      );
      req.body = aiNotAgreed
        ? withUploadAiOff(cardOptions)
        : await this.withClaudeCardsByDefault(
            req,
            res,
            owner,
            storedCardOptions,
            cardOptions,
            providerRefusal
          );
      if (!this.wordLayoutCanAsk(req, res)) {
        req.body = withoutWordLayoutFields(req.body);
      }
      const settings = new CardOption(req.body);
      const ws = new Workspace(true, 'fs');
      const paying = isPaying(res.locals);
      if (
        this.uploadEntry(req, res) !== 'web' &&
        documentUploadMayCallAi(
          req.files as UploadedFile[],
          settings,
          paying
        ) &&
        documentNeedsChatAgreement(
          aiProvider,
          consentedChatProviderOf(res.locals)
        )
      ) {
        throw (await providerRefusal()) ?? new AiProviderConsentRequiredError();
      }
      if (
        settings.claudeAIFlashcards &&
        mayReachClaude(req.files as UploadedFile[])
      ) {
        const refusal = await providerRefusal();
        if (refusal != null) throw refusal;
        Object.assign(
          res.locals,
          await this.creditsForUpload(
            owner,
            paying,
            giftChoiceFromCard ? () => giftNetworkHash(req) : null
          )
        );
      }

      if (owner != null && settings.n2aBasic == null) {
        await this.settingsRepository.attachCustomTemplates(
          String(owner),
          settings
        );
      }

      track('upload_started', {
        userId: owner != null ? Number(owner) : null,
        anonymousId: this.trackedAnonId(req),
        props: {
          ...this.baseFunnelProps(req, res),
          ...uploadEntryProps(req.body),
          device: classifyDevice(req.headers?.['user-agent']),
        },
      });

      const files = req.files as UploadedFile[];
      if (
        owner != null &&
        files.length === 1 &&
        isImageOnlyUpload(files) &&
        !aiNotAgreed
      ) {
        return await this.handleImageUpload(
          req,
          res,
          String(owner),
          paying,
          uploadAiSubjectOf(positiveId(owner), aiProvider),
          consentedChatProviderOf(res.locals)
        );
      }
      if (isImageOnlyUpload(files)) {
        return this.respondImageOnlyNoText(req, res, files);
      }

      if (
        owner != null &&
        (paying || creditsCanConvert(res)) &&
        settings.claudeAIFlashcards
      ) {
        return await this.handleAsyncUpload(
          req,
          res,
          UploadService.withoutPdfQuestion(req, settings),
          ws,
          String(owner),
          paying
        );
      }

      if (
        owner != null &&
        paying &&
        isSlowUpload(files, settings.pdfFallback)
      ) {
        return await this.handleAsyncUpload(
          req,
          res,
          settings,
          ws,
          String(owner),
          paying,
          'upload'
        );
      }

      // A request that carries a pass token meant to use a pass; when that
      // token no longer validates (expired, refused) it must not fall into
      // the free preview instead.
      const presentedPassToken = req.headers?.['x-pass-token'] != null;
      if (
        owner == null &&
        !paying &&
        !presentedPassToken &&
        settings.claudeAIFlashcards
      ) {
        const preview = await this.runAnonymousAiPreview(req, res, files);
        if (preview != null) {
          return res.status(200).json(preview);
        }
      }

      const cardReservation = new MonthlyCardReservation(this.usersRepository);
      try {
        return await this.handleSyncUpload(
          req,
          res,
          settings,
          ws,
          paying,
          cardReservation
        );
      } catch (error) {
        await cardReservation.giveBack();
        throw error;
      } finally {
        cardReservation.release();
      }
    } catch (err) {
      if (err instanceof MonthlyLimitError) {
        const owner = getOwner(res);
        const userId = owner != null ? Number(owner) : null;
        const source = this.resolveUploadSource(req);
        const anonymousId = this.trackedAnonId(req);
        track('conversion_failed', {
          userId,
          anonymousId,
          props: {
            ...this.baseFunnelProps(req, res),
            reason: 'monthly_limit',
          },
        });
        track('paywall_shown', {
          userId,
          anonymousId,
          props: {
            source,
            kind: 'card_count',
            ...(err.deck_cap == null
              ? signedInWallArmProps(await this.signedInWallArm(req, res))
              : {}),
          },
        });
        if (
          res.locals.mcp_auth === true &&
          owner != null &&
          isConnectorPlanHoldEligible(req.files as UploadedFile[] | undefined)
        ) {
          res.set('X-Cards-Over-Limit', err.whole_deck.toString());
          if (err.deck_cap != null) {
            res.set(DECK_CARD_CAP_HEADER, err.deck_cap.toString());
          }
        }
        return res.redirect(monthlyLimitWallPath(err));
      } else if (err instanceof WordLayoutChoiceError) {
        const owner = getOwner(res);
        track('word_layout_asked', {
          userId: owner != null ? Number(owner) : null,
          anonymousId: this.trackedAnonId(req),
          props: {
            blank_share_bucket: blankShareBucket(err.choice),
            offered_count: err.choice.offers.length,
            saved_missed: err.choice.savedLayout != null,
          },
        });
        return res.status(409).json(toWordLayoutChoiceResponse(err.choice));
      } else if (err instanceof AnonymousCardCapError) {
        const owner = getOwner(res);
        const userId = owner != null ? Number(owner) : null;
        const source = this.resolveUploadSource(req);
        const anonymousId = analyticsAnonId(
          req,
          this.resolveSignedOutAnonId(req, res)
        );
        track('conversion_failed', {
          userId,
          anonymousId,
          props: {
            ...this.baseFunnelProps(req, res),
            reason: 'anonymous_cap',
            card_count_bucket: toCardCountBucket(err.cardsFound),
          },
        });
        track('paywall_shown', {
          userId,
          anonymousId,
          props: { source, kind: 'anonymous' },
        });
        return res.redirect(`/limit?kind=anonymous&cards=${err.cardsFound}`);
      } else if (isLimitError(err as Error)) {
        handleUploadLimitError(req, res);
      } else if (err instanceof EmptyDeckError) {
        const files = req.files as UploadedFile[] | undefined;
        const filename = files?.[0]?.originalname ?? 'your file';
        if (err.sourceFormat === 'markdown') {
          await this.trackEmptyDeck(req, res, err);
          const body: MarkdownLossyResponse = {
            code: 'markdown_likely_lossy',
            message: MARKDOWN_LIKELY_LOSSY_REASON,
            filename,
          };
          return res.status(400).json(body);
        }
        if (isImageOnlyUpload(files)) {
          return this.respondImageOnlyNoText(req, res, files);
        }
        const reading = await readEmptyUpload(
          files,
          readUploadBytes,
          requestReadOwner(req, res)
        );
        // A zip of nothing but images is the photo case in a wrapper: send
        // it to Photo to Deck like a bare image, not to the toggle advice.
        if (files?.length === 1 && isImageOnlyZip(reading)) {
          return this.respondImageOnlyNoText(req, res, files, 'zip');
        }
        await this.trackEmptyDeck(req, res, err);
        const body: EmptyDeckResponse = {
          code: 'empty_export',
          message:
            'No cards were found in this file. Most files need a toggle-list (Notion) or a question/answer pair to become cards. See common problems for the formats that work.',
          filename,
          docsLink: '/documentation/help/common-problems',
          empty_reason: err.reason,
          reading,
          // A multi-file submit stops at the first empty file, so an offer
          // would describe only that file; the form offers nothing for those.
          rescue: files?.length === 1 ? err.rescueCandidates : [],
        };
        return res.status(400).json(body);
      } else if (err instanceof Error && err.name === 'EmptyContentError') {
        return res.status(400).json({
          code: 'empty_content',
          message: err.message,
        });
      } else if (err instanceof DeckTooLargeError) {
        const body: DeckTooLargeResponse = {
          message: DECK_TOO_LARGE_MESSAGE,
        };
        return res.status(400).json(body);
      } else if (isWorkerTerminationError(err)) {
        console.info('[UploadService] sync upload interrupted by pool drain');
        return res.status(503).json({
          code: 'unknown',
          message: WORKER_INTERRUPTED_REASON,
        });
      } else if (isConversionTimedOutError(err)) {
        console.error('[UploadService] sync upload stopped at the run limit', {
          runMs: err.runMs,
        });
        this.trackUploadFailed(req, res, uploadFailureReason(err));
        await shareErrorForDebugging(req, err);
        return res.status(400).json({
          code: 'worker_timeout',
          message: jobFailureReasonFromError(err),
        });
      } else if (isConversionChildCrashedError(err)) {
        const outOfMemory = isConversionOutOfMemoryError(err);
        console.error(
          '[UploadService] sync upload conversion process crashed',
          {
            exitCode: err.exitCode,
            signal: err.signal,
            lastRssBytes: err.lastRssBytes,
            outOfMemory,
          }
        );
        this.trackUploadFailed(req, res, uploadFailureReason(err));
        await shareErrorForDebugging(req, err);
        if (outOfMemory) {
          return res.status(400).json({
            code: 'too_large',
            message: CONVERSION_OUT_OF_MEMORY_REASON,
          });
        }
        return res.status(500).json({
          code: 'unknown',
          message: CONVERSION_PROCESS_CRASHED_REASON,
        });
      } else if (
        isWordDocumentTooLongError(err) ||
        isHtmlTooLargeToParseError(err)
      ) {
        this.trackUploadFailed(req, res, uploadFailureReason(err));
        return res.status(400).json({
          code: 'too_large',
          message: CONVERSION_OUT_OF_MEMORY_REASON,
        });
      } else if (isHtmlNestedTooDeeplyError(err)) {
        this.trackUploadFailed(req, res, uploadFailureReason(err));
        return res.status(400).json({
          code: 'nested_too_deeply',
          message: HTML_NESTED_TOO_DEEPLY_REASON,
        });
      } else if (err instanceof UploadFileUnavailableError) {
        // A visitor who leaves the page mid-upload takes the request with
        // them: the socket closes, multer removes the temp files, and the
        // conversion then finds nothing to read. That is not an incomplete
        // upload, and there is no one left to answer (#4761).
        const clientLeft = req.aborted || res.writableEnded || res.destroyed;
        this.trackUploadFailed(
          req,
          res,
          clientLeft ? 'client_left' : 'upload_incomplete'
        );
        if (clientLeft) {
          return;
        }
        return res.status(400).json({
          code: 'upload_incomplete',
          message:
            'Your upload didn’t finish, so there was nothing to convert. Upload the file again.',
        });
      } else if (
        err instanceof Error &&
        parsePdfFallbackChoiceSentinel(err.message) != null
      ) {
        const choice = parsePdfFallbackChoiceSentinel(err.message);
        this.trackUploadFailed(req, res, PDF_CHOICE_PENDING_REASON);
        return res.status(409).json({
          code: 'choose_pdf_mode',
          reason: choice?.reason,
          page_count: choice?.pageCount,
        });
      } else if (err instanceof Error && isPdfPasswordSentinel(err.message)) {
        const filename = parsePdfPasswordSentinel(err.message) ?? 'your file';
        return res.status(400).json({
          error: 'needs_password',
          reason: 'missing_password',
          filename,
        });
      } else if (isUnreadablePdfError(err)) {
        if (!isExpectedUploadState(err)) {
          this.trackUploadFailed(req, res, 'pdf_unreadable');
        }
        return res.status(400).json({
          code: 'pdf_processing_failed',
          message: PDF_UNREADABLE_REASON,
        });
      } else if (
        err instanceof Error &&
        /^docx_parse_failed/.test(err.message)
      ) {
        return res.status(400).json({
          code: 'docx_processing_failed',
          message:
            "We couldn't read this .docx. It may have been renamed from another format. Try re-exporting it from Word or Google Docs.",
        });
      } else if (isExpectedUploadState(err)) {
        console.info('[UploadService] sync upload user-input state', {
          kind: (err as Error).name,
        });
        return sendErrorResponse(res, err as Error);
      } else {
        this.trackUploadFailed(req, res, uploadFailureReason(err));
        return ErrorHandler(res, req, err as Error);
      }
    }
  }

  private static conversionFingerprint(
    owner: string,
    files: UploadedFile[]
  ): string {
    const hash = createHash('sha256');
    hash.update(owner);
    const sorted = [...files].sort((a, b) =>
      a.originalname.localeCompare(b.originalname)
    );
    for (const file of sorted) {
      hash.update('\0');
      hash.update(file.originalname);
      hash.update(String(file.size ?? ''));
      if (file.buffer != null) {
        hash.update(file.buffer);
      }
    }
    return hash.digest('hex');
  }

  private async handleAsyncUpload(
    req: express.Request,
    res: express.Response,
    settings: CardOption,
    ws: Workspace,
    owner: string,
    paying: boolean,
    jobType: 'claude' | 'upload' = 'claude'
  ) {
    const started = await this.startAsyncConversion(
      req,
      res,
      UploadService.withoutWordLayoutQuestion(req, settings),
      ws,
      owner,
      paying,
      jobType
    );
    if (!started) {
      return res.status(409).json({
        code: 'conversion_in_flight',
        message:
          "We're already converting this file. It'll land in My Decks in a few minutes — no need to upload again.",
      });
    }
    return res.status(202).json({ jobId: ws.id });
  }

  // Starts the job and returns without answering the request, so a background
  // conversion that finds nothing can start its AI retry after the 202 went out.
  private async startAsyncConversion(
    req: express.Request,
    res: express.Response,
    settings: CardOption,
    ws: Workspace,
    owner: string,
    paying: boolean,
    jobType: 'claude' | 'upload'
  ): Promise<boolean> {
    const files = req.files as UploadedFile[];
    const fingerprint = UploadService.conversionFingerprint(owner, files);
    if (this.inFlightConversions.has(fingerprint)) {
      return false;
    }
    this.inFlightConversions.add(fingerprint);
    let retriedWithAi = false;
    let jobRowRemovedHere = false;
    const title =
      files.length === 1 ? files[0].originalname : `${files.length} files`;
    let job: number | null;
    try {
      job =
        (await this.jobRepository.create(ws.id, owner, title, jobType))?.id ??
        null;
    } catch (err) {
      this.inFlightConversions.delete(fingerprint);
      throw err;
    }
    persistConversionSettings(ws.location, req.body);

    const ownerForEvent = Number(owner);
    track('conversion_started', {
      userId: Number.isFinite(ownerForEvent) ? ownerForEvent : null,
      anonymousId: this.trackedAnonId(req),
      props: { source: this.resolveUploadSource(req), mode: 'async' },
    });

    const source = this.resolvePersistedSource(req);
    const useCase = new GeneratePackagesUseCase();
    const ownerNumeric = Number(owner);
    const ownerId =
      Number.isFinite(ownerNumeric) && ownerNumeric > 0 ? ownerNumeric : null;
    const knownGuids = await this.loadKnownGuids(ownerId);
    const uploadIdentity = await this.loadUploadIdentityLedger(ownerId);
    const existingCardFingerprints = await this.loadExistingCardFingerprints(
      ownerId,
      settings,
      paying
    );
    const funding = creditFundingOf(res);
    const admittedOnCredits = paidWithCredits(funding);
    const creditMarker = handOffCreditMarker(res);
    markUploadsHandedOff(res);
    const conversion = useCase
      .execute(
        paying,
        req.files as UploadedFile[],
        settings,
        ws,
        async (step) => {
          await this.jobRepository.updateJobStatus(ws.id, owner, step);
        },
        ownerId,
        {
          knownGuids,
          uploadIdentity,
          existingCardFingerprints,
          requestId: res.locals.requestId,
          anonymousPassId: getAnonymousPassId(res),
          ...creditContextOf(res),
          cancelWithJob: { objectId: ws.id, owner, jobRowId: job },
        }
      )
      .then(async ({ packages, warnings, cardFingerprints }) => {
        if (await this.jobWasCancelled(ws.id, owner, job)) {
          await this.keepWhatClaudeMadeBeforeCancel(
            { ws, job },
            { owner, ownerId, paying, funding },
            settings,
            packages,
            cardFingerprints,
            source
          );
          return;
        }
        this.recordIssuedGuids(packages, ownerId, settings);
        this.recordUploadIdentityMetric(packages, ownerId);
        this.recordCardFingerprints(ownerId, cardFingerprints);
        // The async upload becomes an `uploads` row (the job is deleted on
        // promotion), and `uploads` has no per-upload notice column, so a
        // fallback warning cannot reach My decks without a new column
        // — deferred rather than adding a second migration to this PR. Surface
        // it in the logs so a credits-driven fallback is not silent.
        if (includesPartialCreditsWarning(warnings)) {
          console.info(
            '[UploadService] async upload stopped part-way on AI credits, shipping the part Claude made',
            { job }
          );
        } else if (includesAiCreditsWarning(warnings)) {
          console.info(
            '[UploadService] async upload fell back to the parser on AI credits',
            { job }
          );
        }
        if (firstZipPhotoReadsCapped(warnings) != null) {
          console.info(
            '[UploadService] async upload kept zip photos past the AI read cap as plain images',
            { job }
          );
        }
        const skippedAiFiles = aiFileFailures(warnings ?? []);
        if (skippedAiFiles.length > 0) {
          console.info(
            '[UploadService] async upload shipped without files Claude made no cards from',
            { job, skippedAiFiles: skippedAiFiles.length }
          );
        }
        const totalCards = packages.reduce((s, p) => s + (p.cardCount ?? 0), 0);
        // Scores record either way. The conversion-output stats below stay
        // behind the gate — they count delivered cards — but a conversion that
        // produced nothing is the most informative row the score table can
        // hold, and gating it left the corpus made only of successes.
        this.recordDeckScores(
          packages,
          ownerId,
          this.resolveScoreSource(req, res),
          uploadInputFormat(req.files as UploadedFile[])
        );
        if (totalCards > 0) {
          this.recordConversionOutput(
            packages,
            ownerId,
            this.resolveScoreSource(req, res),
            uploadInputFormat(req.files as UploadedFile[])
          );
          logEmptyBackAttribution(packages, this.resolveUploadSource(req));
          const decks = await decksToStore(
            ws.id,
            ws.location,
            packages.map((p) => ({
              apkgPath: p.apkgPath,
              cardCount: p.cardCount ?? 0,
              engine: p.engine,
            }))
          );
          const deliveredCards = cardsIn(decks);
          const counted = cardsCountedTowardMonth(admittedOnCredits, decks);
          await this.checkMonthlyCardLimit(owner, counted, paying);
          noteCardsLeftUncounted(job, decks, counted, funding);
          jobRowRemovedHere = true;
          await this.promoteClaudeJobToUpload(
            ws.id,
            owner,
            decks,
            counted,
            source,
            skippedAiFiles
          );
          track('conversion_succeeded', {
            userId: Number(owner),
            anonymousId: this.trackedAnonId(req),
            props: {
              ...this.baseFunnelProps(req, res),
              card_count_bucket: toCardCountBucket(deliveredCards),
              ...this.pdfPageCountProps(packages),
            },
          });
        } else if (
          jobType === 'upload' &&
          this.canFallBackToClaude(req, ownerId, paying) &&
          this.fallbackNeedsChatAgreement(req, res)
        ) {
          await this.jobRepository.updateJobStatus(
            ws.id,
            owner,
            'failed',
            AI_PROVIDER_CONSENT_REQUIRED_MESSAGE
          );
        } else if (
          jobType === 'upload' &&
          this.canFallBackToClaude(req, ownerId, paying)
        ) {
          track('ai_fallback_triggered', {
            userId: ownerId,
            anonymousId: this.trackedAnonId(req),
            props: {
              reason: 'empty_deck',
              source: this.resolveUploadSource(req),
            },
          });
          jobRowRemovedHere = true;
          await this.jobRepository.deleteRunningJob(ws.id, owner);
          this.inFlightConversions.delete(fingerprint);
          retriedWithAi = true;
          try {
            await this.startAsyncConversion(
              req,
              res,
              this.buildClaudeFallbackSettings(req, settings),
              new Workspace(true, 'fs'),
              owner,
              paying,
              'claude'
            );
          } catch (retryError) {
            this.inFlightConversions.delete(fingerprint);
            throw retryError;
          }
        } else {
          logNoPackageDiagnostics(
            req.files as UploadedFile[],
            everyFile,
            requestReadOwner(req, res)
          );
          await this.jobRepository.updateJobStatus(
            ws.id,
            owner,
            'failed',
            jobFailureReasonFromError(new EmptyDeckError(), ws.id)
          );
        }
      })
      .catch(async (err: unknown) => {
        if (
          !jobRowRemovedHere &&
          (await this.jobWasCancelled(ws.id, owner, job))
        ) {
          console.info(
            '[UploadService] cancelled job ended with nothing kept',
            {
              job,
              kind: err instanceof Error ? err.name : 'unknown',
            }
          );
          return;
        }
        if (isWorkerTerminationError(err)) {
          console.info('[UploadService] async job interrupted by pool drain', {
            job,
          });
          await this.jobRepository.updateJobStatus(
            ws.id,
            owner,
            'interrupted',
            WORKER_INTERRUPTED_REASON
          );
          return;
        }
        if (isExpectedUploadState(err) || isPageLimitError(err)) {
          console.info('[UploadService] async job user-input state', {
            job,
            requestId: res.locals.requestId,
            kind: userInputStateKind(err),
          });
          // Expected, so nothing alerts, but the refusal is still counted
          // apart from a real out-of-memory crash.
          if (
            isWordDocumentTooLongError(err) ||
            isHtmlTooLargeToParseError(err) ||
            isHtmlNestedTooDeeplyError(err) ||
            isPageLimitError(err)
          ) {
            this.trackUploadFailed(req, res, uploadFailureReason(err));
          }
        } else {
          console.error('[UploadService] async job failed', {
            job,
            requestId: res.locals.requestId,
            error: errorWithoutObjectIds(err),
          });
          this.trackUploadFailed(
            req,
            res,
            uploadFailureReason(err),
            err instanceof EmptyDeckError ? { empty_reason: err.reason } : {}
          );
        }
        const reason = resolveAsyncFailureReason(err, ws.id);
        await this.jobRepository.updateJobStatus(
          ws.id,
          owner,
          'failed',
          reason
        );
      })
      .finally(() => {
        releaseCreditMarker(creditMarker);
        if (!retriedWithAi) {
          this.inFlightConversions.delete(fingerprint);
        }
      });
    trackJobOutcome(conversion);

    return true;
  }

  // Cancel in My decks deletes the job row, from whichever process served it.
  private async jobWasCancelled(
    objectId: string,
    owner: string,
    job: number | null
  ) {
    try {
      return (await this.jobRepository.findJobById(objectId, owner)) == null;
    } catch (error) {
      console.warn(
        '[UploadService] could not read whether the job was cancelled',
        {
          job,
          name: error instanceof Error ? error.name : 'unknown',
        }
      );
      return false;
    }
  }

  // A cancelled job keeps the decks Claude made before the cancel, counted
  // toward the month as an uncancelled job counts them. A deck the parser
  // built is dropped, so cancelling never ships parser cards it did not ask
  // for, and never starts the AI fallback.
  private async keepWhatClaudeMadeBeforeCancel(
    { ws, job }: { ws: Workspace; job: number | null },
    account: {
      owner: string;
      ownerId: number | null;
      paying: boolean;
      funding: UploadCreditFunding;
    },
    settings: CardOption,
    packages: Package[],
    cardFingerprints: string[] | undefined,
    source: UploadSource | null
  ): Promise<void> {
    const { owner, ownerId, paying, funding } = account;
    const madeByClaude = packages.filter(
      (p) => p.engine === 'claude' && (p.cardCount ?? 0) > 0
    );
    if (madeByClaude.length === 0) {
      console.info('[UploadService] cancelled job ended with nothing kept', {
        job,
      });
      return;
    }
    this.recordIssuedGuids(madeByClaude, ownerId, settings);
    this.recordUploadIdentityMetric(madeByClaude, ownerId);
    this.recordCardFingerprints(ownerId, cardFingerprints);
    const decks = await decksToStore(
      ws.id,
      ws.location,
      madeByClaude.map((p) => ({
        apkgPath: p.apkgPath,
        cardCount: p.cardCount ?? 0,
        engine: p.engine,
      }))
    );
    const counted = cardsCountedTowardMonth(paidWithCredits(funding), decks);
    await this.checkMonthlyCardLimit(owner, counted, paying);
    noteCardsLeftUncounted(job, decks, counted, funding);
    await this.promoteClaudeJobToUpload(ws.id, owner, decks, counted, source);
    console.info('[UploadService] cancelled job kept the cards Claude made', {
      job,
      decks: decks.length,
      cards: cardsIn(decks),
    });
  }

  private canFallBackToClaude(
    req: express.Request,
    owner: number | null,
    paying: boolean
  ): boolean {
    if (owner == null || !paying) {
      return false;
    }
    const files = req.files as UploadedFile[] | undefined;
    if (isImageOnlyUpload(files)) {
      return false;
    }
    const rawFlag = (req.body as Record<string, unknown> | undefined)?.[
      'claude-ai-flashcards'
    ];
    if (rawFlag === 'false') {
      return false;
    }
    const totalBytes = (files ?? []).reduce((sum, file) => sum + file.size, 0);
    return totalBytes <= AI_FALLBACK_MAX_BYTES;
  }

  private fallbackNeedsChatAgreement(
    req: express.Request,
    res: express.Response
  ): boolean {
    const agreed = (req.body as Record<string, unknown> | undefined)?.[
      AGREED_AI_PROVIDER_FIELD
    ];
    return (
      this.uploadEntry(req, res) !== 'web' &&
      documentNeedsChatAgreement(
        typeof agreed === 'string' ? agreed : '',
        consentedChatProviderOf(res.locals)
      )
    );
  }

  // The browser fills the body from localStorage, so a key it never saved is
  // absent rather than false; the account's stored options fill those gaps.
  private async resolveCardOptionInput(
    owner: string | number | null | undefined,
    body: unknown
  ): Promise<Record<string, unknown>> {
    const stored =
      owner == null
        ? null
        : await this.usersRepository.getCardOptions(String(owner));
    return UploadService.mergedCardOptionInput(owner, stored, body);
  }

  private static mergedCardOptionInput(
    owner: string | number | null | undefined,
    stored: unknown,
    body: unknown
  ): Record<string, unknown> {
    const requestOptions =
      body != null && typeof body === 'object'
        ? (body as Record<string, unknown>)
        : {};
    if (owner == null) {
      return requestOptions;
    }
    return mergeStoredCardOptions(stored, requestOptions);
  }

  // Only the upload page asks how a Word file is written, and only for one
  // file it still holds: a cloud import, a zip, several files, MCP and the
  // app convert exactly as before.
  private wordLayoutCanAsk(req: express.Request, res: express.Response) {
    const files = (req.files as UploadedFile[] | undefined) ?? [];
    const source = this.resolveUploadSource(req);
    return (
      this.uploadEntry(req, res) === 'web' &&
      (source === 'upload' || source === 'web') &&
      files.length === 1 &&
      isDocxFile(files[0].originalname)
    );
  }

  private static withoutWordLayoutQuestion(
    req: express.Request,
    settings: CardOption
  ): CardOption {
    if (!settings.askWordLayout) return settings;
    const copy = new CardOption({
      ...((req.body ?? {}) as Record<string, string>),
      'pdf-fallback': settings.pdfFallback,
      'ask-word-layout': 'false',
    });
    copy.n2aBasic = settings.n2aBasic;
    copy.n2aCloze = settings.n2aCloze;
    copy.n2aInput = settings.n2aInput;
    return copy;
  }

  // The app and the connector show no company beside the file, so they follow
  // the one the account is on when the file arrives. A page that names none is
  // from before the choice existed and said Anthropic.
  private async uploadAiProvider(
    req: express.Request,
    res: express.Response,
    userId: number | null,
    sent: unknown
  ): Promise<string> {
    if (sent !== undefined) {
      return typeof sent === 'string' ? sent : '';
    }
    return this.uploadEntry(req, res) === 'web'
      ? 'anthropic'
      : aiProviderInForce(aiProviderSubjectOf(userId));
  }

  private uploadEntry(
    req: express.Request,
    res: express.Response
  ): UploadEntry {
    if (res.locals.mcp_auth === true) return 'mcp';
    return this.resolvePersistedSource(req) === 'app' ? 'app' : 'web';
  }

  // The signed-in wall split covers free accounts uploading on the web. The
  // connector and the native app keep their own limit behaviour. A Word file
  // that can be asked about its layout stays out too: the question is decided
  // on the cards that fit in one arm and on the whole deck in the other.
  private async signedInWallArm(
    req: express.Request,
    res: express.Response
  ): Promise<SignedInWallArm> {
    const owner = getOwner(res);
    if (
      owner == null ||
      isPaying(res.locals) ||
      this.uploadEntry(req, res) !== 'web' ||
      this.wordLayoutCanAsk(req, res)
    ) {
      return 'off';
    }
    return signedInWallArmFor(owner, aiCreditHolderReaders(this.aiGiftReaders));
  }

  private trackWallSplitExposure(
    req: express.Request,
    owner: string | number,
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
        source: this.resolveUploadSource(req),
      },
    });
  }

  private async withClaudeCardsByDefault(
    req: express.Request,
    res: express.Response,
    owner: string | number | null | undefined,
    storedCardOptions: unknown,
    options: Record<string, unknown>,
    providerRefusal: () => Promise<AiProviderUnavailableError | null>
  ): Promise<Record<string, unknown>> {
    const files = (req.files as UploadedFile[] | undefined) ?? [];
    const ownerId = owner == null ? null : Number(owner);
    const paying = isPaying(res.locals);
    const turnOn = await claudeCardsByDefault(
      {
        ownerId,
        paying,
        entry: this.uploadEntry(req, res),
        fileNames: files.map((file) => file.originalname),
        options,
        storedOptions: storedCardOptions,
        giftPays:
          ownerId == null
            ? undefined
            : async () =>
                (await providerRefusal()) == null &&
                giftWouldPayForUpload(ownerId, { gift: this.aiGiftReaders }),
      },
      this.usersRepository
    );
    if (!turnOn) return options;
    const refusal = await providerRefusal();
    if (refusal != null) throw refusal;
    // With no credits left the job would only fall back to the parser, later
    // and through a queue, so the default is not applied.
    const budget = paying
      ? { userId: ownerId }
      : { userId: ownerId, aiGift: 'only' as const };
    if ((await getAiBudgetStatus(budget)).exhausted) {
      return options;
    }
    track('upload_ai_default_applied', {
      userId: ownerId,
      props: paying
        ? { format: uploadInputFormat(files) }
        : { format: uploadInputFormat(files), reason: 'gift' },
    });
    return { ...options, 'claude-ai-flashcards': 'true' };
  }

  // A background job has nobody to answer "what should the PDF become", so it
  // keeps the page pairs it always made.
  private static withoutPdfQuestion(
    req: express.Request,
    settings: CardOption
  ): CardOption {
    if (settings.pdfFallback !== 'ask') return settings;
    const copy = new CardOption({
      ...((req.body ?? {}) as Record<string, string>),
      'pdf-fallback': 'pairs',
    });
    copy.n2aBasic = settings.n2aBasic;
    copy.n2aCloze = settings.n2aCloze;
    copy.n2aInput = settings.n2aInput;
    return copy;
  }

  private buildClaudeFallbackSettings(
    req: express.Request,
    base: CardOption
  ): CardOption {
    const body = (req.body ?? {}) as Record<string, string>;
    const fallback = new CardOption({
      ...body,
      'claude-ai-flashcards': 'true',
      'pdf-fallback': 'pairs',
    });
    fallback.n2aBasic = base.n2aBasic;
    fallback.n2aCloze = base.n2aCloze;
    fallback.n2aInput = base.n2aInput;
    return fallback;
  }

  private async handleSyncUpload(
    req: express.Request,
    res: express.Response,
    requestedSettings: CardOption,
    ws: Workspace,
    paying: boolean,
    cardReservation: MonthlyCardReservation
  ) {
    let settings = requestedSettings;
    const owner = getOwner(res);
    const conversionStart = new Date();
    track('conversion_started', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: analyticsAnonId(req, this.resolveSignedOutAnonId(req, res)),
      props: { source: this.resolveUploadSource(req), mode: 'sync' },
    });

    const useCase = new GeneratePackagesUseCase();
    const syncOwnerNumeric = Number(owner);
    const syncOwnerId =
      Number.isFinite(syncOwnerNumeric) && syncOwnerNumeric > 0
        ? syncOwnerNumeric
        : null;
    const knownGuids = await this.loadKnownGuids(syncOwnerId);
    const uploadIdentity = await this.loadUploadIdentityLedger(syncOwnerId);
    const existingCardFingerprints = await this.loadExistingCardFingerprints(
      syncOwnerId,
      settings,
      paying
    );
    const holdAnonId = this.resolveHoldAnonId(req, res);
    let cardLimit = holdAnonId != null ? ANONYMOUS_CARD_CAP : undefined;

    // Parity with the job-queue path (performConversion): a signed-in free user
    // over their remaining monthly allowance gets a deck truncated to what is
    // left instead of a hard refuse. Only single-file supported uploads thread
    // the cardLimit through the worker's PrepareDeck truncation, so gating on
    // isPartialDeliveryEligible keeps the cumulative monthly math correct — one
    // deck truncated to remaining. Every other shape falls through to the
    // post-generation check below and refuses exactly as before.
    // While the signed-in wall split runs, the wall arm skips the truncation, so
    // its deck meets the post-generation check and is refused like any other
    // upload over the limit. An arm is only set where the two arms part.
    let signedInMonthlyPartial = false;
    let wallSplitArm: SignedInWallArm = 'off';
    let deckCardCap: number | null = null;
    if (
      owner != null &&
      !paying &&
      cardLimit == null &&
      isPartialDeliveryEligible(req.files as UploadedFile[] | undefined)
    ) {
      const { remaining, deckCap } = await new CheckMonthlyCardLimitUseCase(
        this.usersRepository
      ).allowance(owner);
      if (deckCap != null) {
        cardLimit = remaining;
        signedInMonthlyPartial = true;
        deckCardCap = deckCap;
      } else if (remaining > 0) {
        wallSplitArm = await this.signedInWallArm(req, res);
        if (wallSplitArm !== 'wall') {
          cardLimit = remaining;
          signedInMonthlyPartial = true;
        }
      } else {
        settings = UploadService.withoutWordLayoutQuestion(req, settings);
      }
    }

    const {
      packages,
      warnings: generatedWarnings,
      cardFingerprints,
      cardsHeldBack,
      emptyReason,
      rescueCandidates,
    } = await useCase.execute(
      paying,
      req.files as UploadedFile[],
      settings,
      ws,
      undefined,
      syncOwnerId,
      {
        knownGuids,
        uploadIdentity,
        existingCardFingerprints,
        requestId: res.locals.requestId,
        anonymousPassId: getAnonymousPassId(res),
        ...(cardLimit != null ? { cardLimit } : {}),
      }
    );
    // A gift that is spent, or busy with another conversion of this account,
    // built this deck with the standard parser: say which.
    const giftStop = creditStopOf(res);
    const warnings =
      giftStop == null
        ? generatedWarnings
        : [...(generatedWarnings ?? []), creditStopWarning(giftStop)];
    this.recordIssuedGuids(packages, syncOwnerId, settings);
    this.recordUploadIdentityMetric(packages, syncOwnerId);
    this.recordCardFingerprints(syncOwnerId, cardFingerprints);

    const totalCards = packages.reduce((s, p) => s + (p.cardCount ?? 0), 0);
    const syncOwnerIdOrNull = owner != null ? Number(owner) : null;

    // The exhausted event fires once per window from the balance reader
    // (getAiBudgetStatus) the moment it observes a ≤ 0 balance — the pre-check
    // and every per-call guard go through it — so this path does not fire it.

    // Before the empty-deck throw, so a document that produced nothing still
    // lands a row — that population is the one a rescue has to clear.
    this.recordDeckScores(
      packages,
      syncOwnerIdOrNull,
      this.resolveScoreSource(req, res),
      uploadInputFormat(req.files as UploadedFile[])
    );

    if (totalCards === 0) {
      logNoPackageDiagnostics(
        req.files as UploadedFile[],
        notAWordDocument,
        requestReadOwner(req, res)
      );
      // An empty deck because AI credits ran out (e.g. an image with nothing
      // the standard parser can read) surfaces the credits stop, not a generic
      // "no cards" error, and never re-attempts the (also blocked) AI fallback.
      if (includesAiCreditsWarning(warnings)) {
        track('conversion_failed', {
          userId: syncOwnerIdOrNull,
          anonymousId: this.trackedAnonId(req),
          props: {
            ...this.baseFunnelProps(req, res),
            reason: 'ai_credits_exhausted',
          },
        });
        throw new AiCreditsExhaustedError();
      }
      const ownerId = owner != null ? Number(owner) : null;
      if (this.canFallBackToClaude(req, ownerId, paying)) {
        if (this.fallbackNeedsChatAgreement(req, res)) {
          throw new AiProviderConsentRequiredError();
        }
        track('ai_fallback_triggered', {
          userId: ownerId,
          anonymousId: this.trackedAnonId(req),
          props: {
            reason: 'empty_deck',
            source: this.resolveUploadSource(req),
          },
        });
        return await this.handleAsyncUpload(
          req,
          res,
          this.buildClaudeFallbackSettings(req, settings),
          new Workspace(true, 'fs'),
          String(owner),
          paying
        );
      }
      const resolvedEmptyReason = emptyReason ?? 'unknown';
      throw new EmptyDeckError(
        undefined,
        resolvedEmptyReason,
        rescueCandidates ?? []
      );
    }

    this.recordConversionOutput(
      packages,
      owner != null ? Number(owner) : null,
      this.resolveScoreSource(req, res),
      uploadInputFormat(req.files as UploadedFile[])
    );
    logEmptyBackAttribution(packages, this.resolveUploadSource(req));

    const leftOut = packages.reduce((sum, p) => sum + (p.cardsLeftOut ?? 0), 0);
    const wholeDeckCards =
      leftOut === 0 ? totalCards + (cardsHeldBack ?? 0) : totalCards;
    if (owner != null) {
      try {
        await cardReservation.reserve({
          userId: owner,
          candidateCardCount: totalCards,
          isPaying: paying,
        });
      } catch (error) {
        if (error instanceof MonthlyLimitError) {
          this.trackWallSplitExposure(req, owner, wallSplitArm, 'wall');
          throw error.forWholeDeck(wholeDeckCards);
        }
        throw error;
      }
      // The wall arm counts the answerless lines too, so a deck cut only by
      // those is an exposure in both arms.
      if (signedInMonthlyPartial && (cardsHeldBack ?? 0) + leftOut > 0) {
        this.trackWallSplitExposure(req, owner, wallSplitArm, 'partial');
      }
    } else if (owner == null && !paying && totalCards > ANONYMOUS_CARD_CAP) {
      throw new AnonymousCardCapError(totalCards, ANONYMOUS_CARD_CAP);
    }

    const totalEmptyBackCount = packages.reduce(
      (sum, p) => sum + (p.emptyBackCount ?? 0),
      0
    );

    const first = packages[0];
    if (holdAnonId != null && owner == null && (cardsHeldBack ?? 0) > 0) {
      return await this.holdDeckForSignup(
        req,
        res,
        holdAnonId,
        totalCards,
        cardsHeldBack ?? 0,
        packages.length === 1 ? first.name : '',
        leftOut,
        allowedHeldCardOptions({
          ...(settings.pickedWordLayout == null
            ? {}
            : { 'rescue-rule': settings.pickedWordLayout }),
          'pdf-fallback': (req.body as Record<string, unknown> | undefined)?.[
            'pdf-fallback'
          ],
        }),
        first.wordLayout,
        packages.reduce((sum, p) => sum + (p.blankBackCount ?? 0), 0)
      );
    }
    if (packages.length === 1) {
      const apkg = await ws.getFirstAPKG();
      if (!apkg) {
        const name = first ? first.name : 'untitled';
        throw new Error(`Could not produce APKG for ${name}`);
      }
      if (owner != null) {
        try {
          await cardReservation.count(owner, totalCards);
        } catch (error) {
          if (error instanceof MonthlyLimitError) {
            throw error.forWholeDeck(wholeDeckCards);
          }
          throw error;
        }
      }
      let savedDeckKey: string | null = null;
      try {
        const plen = Buffer.byteLength(apkg);
        const duplicateGuidCount = countDuplicateGuids(ws.location);
        // Count only, never the colliding content itself. #4424 stopped
        // counting a differing-back collision as a loss (it forks instead of
        // collapsing now), so this rate should fall after that ships — the
        // signal a day-7 read needs, since the count was never captured
        // server-side before.
        if (duplicateGuidCount > 0) {
          track('upload_duplicate_guids_collapsed', {
            userId: owner != null ? Number(owner) : null,
            anonymousId: this.trackedAnonId(req),
            props: { count: duplicateGuidCount },
          });
        }
        const builtWarnings = [
          apkgOversizeWarning(plen),
          duplicateGuidWarning(duplicateGuidCount),
        ].filter((w): w is string => w != null);
        const syncWarnings =
          builtWarnings.length > 0
            ? [...(warnings ?? []), ...builtWarnings]
            : warnings;
        const totalDroppedImageCount = sumDroppedImages(packages);
        const totalExpiredNotionImageCount = sumExpiredNotionImages(packages);
        const totalColoredTextPageCount = sumColoredTextPages(packages);
        const imageDropReason = resolveImageDropReason(
          packages,
          req.files as UploadedFile[]
        );
        const downloadKey =
          owner == null
            ? null
            : await this.persistSyncDeck(
                owner,
                first.name,
                apkg,
                this.resolvePersistedSource(req),
                res.locals.requestId,
                {
                  droppedImageCount: totalDroppedImageCount,
                  imageDropReason,
                  ...(totalEmptyBackCount > 0
                    ? { emptyBackCount: totalEmptyBackCount }
                    : {}),
                  ...((cardsHeldBack ?? 0) > 0 ? { cardsHeldBack } : {}),
                }
              );
        savedDeckKey = downloadKey;
        if (owner == null) {
          await this.storeAnonymousRecoveryCopy(req, apkg);
        }
        const totalMcqCount = packages.reduce(
          (sum, p) => sum + (p.mcqCount ?? 0),
          0
        );
        const totalMcqSkippedCount = packages.reduce(
          (sum, p) => sum + (p.mcqSkippedCount ?? 0),
          0
        );
        res.set('Content-Length', plen.toString());
        res.set('X-Card-Count', totalCards.toString());
        res.set('X-MCQ-Count', totalMcqCount.toString());
        res.set('X-MCQ-Skipped-Count', totalMcqSkippedCount.toString());
        const exposedHeaders = [
          'File-Name',
          'X-Card-Count',
          'X-MCQ-Count',
          'X-MCQ-Skipped-Count',
        ];
        if (res.locals.aiPreviewUnavailable === true) {
          res.set('X-AI-Preview-Unavailable', '1');
          exposedHeaders.push('X-AI-Preview-Unavailable');
        }
        if (mayReachClaude((req.files as UploadedFile[] | undefined) ?? [])) {
          res.set('X-Claude-Eligible', '1');
          exposedHeaders.push('X-Claude-Eligible');
        }
        if (totalDroppedImageCount > 0) {
          res.set('X-Dropped-Assets', totalDroppedImageCount.toString());
          exposedHeaders.push('X-Dropped-Assets');
        }
        if (imageDropReason != null) {
          res.set('X-Image-Drop-Reason', imageDropReason);
          exposedHeaders.push('X-Image-Drop-Reason');
        }
        if (totalExpiredNotionImageCount > 0) {
          res.set(
            'X-Expired-Notion-Assets',
            totalExpiredNotionImageCount.toString()
          );
          exposedHeaders.push('X-Expired-Notion-Assets');
        }
        if (totalColoredTextPageCount > 0) {
          res.set('X-Colored-Text-Pages', totalColoredTextPageCount.toString());
          exposedHeaders.push('X-Colored-Text-Pages');
        }
        if (totalEmptyBackCount > 0) {
          res.set('X-Empty-Back-Count', totalEmptyBackCount.toString());
          exposedHeaders.push('X-Empty-Back-Count');
        }
        const totalBlankBackCount = packages.reduce(
          (sum, p) => sum + (p.blankBackCount ?? 0),
          0
        );
        if (totalBlankBackCount > 0) {
          res.set('X-Blank-Back-Count', totalBlankBackCount.toString());
          exposedHeaders.push('X-Blank-Back-Count');
        }
        const totalNotionEmptyBackCount = packages.reduce(
          (sum, p) => sum + (p.notionEmptyBackCount ?? 0),
          0
        );
        if (
          totalEmptyBackCount > 0 &&
          totalNotionEmptyBackCount === totalEmptyBackCount
        ) {
          res.set('X-Empty-Back-Source', 'notion');
          exposedHeaders.push('X-Empty-Back-Source');
        }
        const totalCherrySkippedCount = packages.reduce(
          (sum, p) => sum + (p.cherrySkippedCount ?? 0),
          0
        );
        if (totalCherrySkippedCount > 0) {
          res.set('X-Cherry-Skipped-Count', totalCherrySkippedCount.toString());
          exposedHeaders.push('X-Cherry-Skipped-Count');
        }
        const totalFoldedToggleCount = packages.reduce(
          (sum, p) => sum + (p.foldedToggleCount ?? 0),
          0
        );
        if (totalFoldedToggleCount > 0) {
          res.set('X-Folded-Toggle-Count', totalFoldedToggleCount.toString());
          exposedHeaders.push('X-Folded-Toggle-Count');
        }
        const heldBack = cardsHeldBack ?? 0;
        if (heldBack > 0) {
          res.set('X-Cards-Held-Back', heldBack.toString());
          exposedHeaders.push('X-Cards-Held-Back');
          if (deckCardCap != null) {
            res.set(DECK_CARD_CAP_HEADER, deckCardCap.toString());
            exposedHeaders.push(DECK_CARD_CAP_HEADER);
          }
        }
        if (leftOut > 0) {
          res.set('X-Cards-Left-Out', leftOut.toString());
          exposedHeaders.push('X-Cards-Left-Out');
        }
        const heldUntil =
          owner != null && signedInMonthlyPartial && heldBack > 0
            ? await this.holdDeckForPlan(req, res, owner, totalCards, heldBack)
            : null;
        if (heldUntil != null) {
          res.set('X-Held-For-Plan', '1');
          exposedHeaders.push('X-Held-For-Plan');
          if (res.locals.mcp_auth === true) {
            res.set('X-Held-Until', heldUntil.toISOString().slice(0, 10));
          }
        }
        if (packages.some((p) => p.overSplit)) {
          res.set('X-Over-Split', '1');
          exposedHeaders.push('X-Over-Split');
        }
        const rescuedRule = shippedRescueRule(packages);
        if (rescuedRule != null) {
          res.set('X-Structure-Rescued', rescuedRule);
          exposedHeaders.push('X-Structure-Rescued');
        }
        const pdfFallbackMode = packages.find(
          (p) => p.pdfFallbackMode != null
        )?.pdfFallbackMode;
        if (pdfFallbackMode != null) {
          res.set('X-Pdf-Fallback', pdfFallbackMode);
          exposedHeaders.push('X-Pdf-Fallback');
        }
        const warningText = resolveUploadWarning(
          syncWarnings,
          await aiCreditsWarningAudience(
            syncWarnings,
            syncOwnerId,
            readCreditWindowReset
          )
        );
        if (warningText) {
          res.set('X-Warning', latin1HeaderValue(warningText));
          exposedHeaders.push('X-Warning');
          const warningCode = uploadWarningCode(syncWarnings, warningText);
          if (warningCode) {
            res.set('X-Warning-Code', warningCode);
            exposedHeaders.push('X-Warning-Code');
          }
        }
        if (downloadKey != null) {
          res.set('X-Download-Key', downloadKey);
          exposedHeaders.push('X-Download-Key');
        }
        const creditsUsed = await this.resolveSyncCreditsUsed(
          syncOwnerId,
          res.locals.requestId,
          conversionStart
        );
        if (creditsUsed > 0) {
          res.set('X-Credits-Used', creditsUsed.toString());
          exposedHeaders.push('X-Credits-Used');
        }
        res.set('Access-Control-Expose-Headers', exposedHeaders.join(', '));
        first.name = toText(first.name);
        try {
          res.set('File-Name', encodeURIComponent(first.name));
        } catch (err) {
          console.info(`failed to set name ${first.name}`);
          console.error(err);
        }
        res.attachment(`/${first.name}`);
        const bucket = toCardCountBucket(
          heldBack > 0 ? totalCards + heldBack : totalCards
        );
        const wordLayout = first.wordLayout;
        track('conversion_succeeded', {
          userId: owner != null ? Number(owner) : null,
          anonymousId: this.trackedAnonId(req),
          props: {
            ...this.baseFunnelProps(req, res),
            card_count_bucket: bucket,
            ...this.pdfPageCountProps(packages),
            ...(wordLayout == null
              ? {}
              : {
                  word_layout: wordLayout.layout,
                  word_layout_source: wordLayout.source,
                  blank_backs_after: totalBlankBackCount > 0,
                }),
            ...(heldBack > 0 || leftOut > 0
              ? {
                  card_limit_partial: true,
                  cards_held_back: heldBack,
                  ...(leftOut > 0 ? { cards_left_out: leftOut } : {}),
                  ...(heldUntil != null ? { held_for_plan: true } : {}),
                }
              : {}),
          },
        });
        return res.status(200).send(apkg);
      } catch (error) {
        if (owner != null && savedDeckKey != null) {
          await this.discardSavedSyncDeck(owner, savedDeckKey);
        }
        throw error;
      }
    }

    if (owner != null) {
      await cardReservation.count(owner, totalCards);
    }
    track('conversion_succeeded', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: this.trackedAnonId(req),
      props: {
        ...this.baseFunnelProps(req, res),
        card_count_bucket: toCardCountBucket(totalCards),
        ...(chosenRescueRule(packages) != null
          ? { rescue_chosen: chosenRescueRule(packages) }
          : {}),
        ...this.pdfPageCountProps(packages),
      },
    });
    const batchWarningAudience = await aiCreditsWarningAudience(
      warnings,
      syncOwnerIdOrNull,
      readCreditWindowReset
    );
    const batchWarning = resolveUploadWarning(warnings, batchWarningAudience);
    return res.status(200).json(
      await this.buildBatchResponse(
        ws,
        batchWarning,
        sumDroppedImages(packages),
        totalEmptyBackCount,
        shippedRescueRule(packages),
        sumExpiredNotionImages(packages),
        uploadWarningCode(warnings, batchWarning),
        sumColoredTextPages(packages),
        resolveImageDropReason(packages, req.files as UploadedFile[]),
        packages.reduce((sum, p) => sum + (p.blankBackCount ?? 0), 0)
      )
    );
  }

  // Image uploads convert through the same vision pipeline as Photo to Deck
  // (its 5-per-month free quota, unlimited-for-paying gate, and Claude cost all
  // live inside PhotoToFlashcardsUseCase), so dropping a photo on the file
  // uploader succeeds instead of failing with an empty deck. Anonymous and
  // multi-file image uploads never reach here — they keep the image_only_no_text
  // guidance floor.
  private async handleImageUpload(
    req: express.Request,
    res: express.Response,
    owner: string,
    paying: boolean,
    aiProviderSubject: AiProviderSubject,
    consentedProvider: CardModelProviderId | null
  ) {
    const file = (req.files as UploadedFile[])[0];
    track('conversion_started', {
      userId: Number(owner),
      anonymousId: this.trackedAnonId(req),
      props: { source: this.resolveUploadSource(req), mode: 'image' },
    });

    const bytes = await readUploadBytes(file);
    const decoded = bytes == null ? null : decodeUploadImage(bytes);
    if (decoded == null) {
      track('conversion_failed', {
        userId: Number(owner),
        anonymousId: this.trackedAnonId(req),
        props: {
          ...this.baseFunnelProps(req, res),
          reason: 'empty_deck',
          empty_reason: 'no_content',
        },
      });
      throw new EmptyDeckError(undefined, 'no_content');
    }

    const deckName = deckNameFromImageFilename(file.originalname);
    let result: Awaited<ReturnType<PhotoToFlashcardsUseCase['execute']>>;
    try {
      result = await this.photoToFlashcardsUseCase.execute({
        imageBase64: decoded.imageBase64,
        mediaType: decoded.mediaType,
        deckName,
        owner,
        aiProviderSubject,
        consentedProvider,
        isPaying: paying,
        imageDimensions: { width: decoded.width, height: decoded.height },
        usageSurface: 'photo_to_deck_upload',
      });
    } catch (err) {
      if (this.respondToImageConversionError(req, res, err)) {
        return;
      }
      throw err;
    }

    const apkg = await fs.promises.readFile(result.apkgPath);
    fs.promises.unlink(result.apkgPath).catch(() => undefined);

    res.set('Content-Length', Buffer.byteLength(apkg).toString());
    res.set('X-Card-Count', result.cardCount.toString());
    res.set('X-MCQ-Count', result.mcqCount.toString());
    res.set('X-MCQ-Skipped-Count', result.mcqSkippedCount.toString());
    res.set(
      'Access-Control-Expose-Headers',
      'File-Name, X-Card-Count, X-MCQ-Count, X-MCQ-Skipped-Count'
    );
    try {
      res.set('File-Name', encodeURIComponent(deckName));
    } catch (err) {
      console.info(`failed to set name ${deckName}`);
      console.error(err);
    }
    res.attachment(`/${deckName}`);
    track('conversion_succeeded', {
      userId: Number(owner),
      anonymousId: this.trackedAnonId(req),
      props: {
        ...this.baseFunnelProps(req, res),
        card_count_bucket: toCardCountBucket(result.cardCount),
      },
    });
    return res.status(200).send(apkg);
  }

  // Photos never parse as text. Anonymous drops and multi-photo drops have
  // no vision path on this surface, so answer with the Photo to Deck pointer
  // before any parse runs; the parse used to run first and file the attempt
  // as an empty deck in the funnel (#4400).
  private respondImageOnlyNoText(
    req: express.Request,
    res: express.Response,
    files: UploadedFile[] | undefined,
    container: 'image' | 'zip' = 'image'
  ) {
    const owner = getOwner(res);
    track('image_only_no_text_shown', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: this.trackedAnonId(req),
      props: { source: this.resolveUploadSource(req), container },
    });
    const body: ImageOnlyResponse = {
      code: 'image_only_no_text',
      message: IMAGE_ONLY_NO_TEXT_MESSAGE,
      filename: files?.[0]?.originalname ?? 'your file',
      photoToDeckUrl: '/photo-to-deck',
    };
    return res.status(400).json(body);
  }

  private respondToImageConversionError(
    req: express.Request,
    res: express.Response,
    err: unknown
  ): boolean {
    const status = imageConversionErrorStatus(err);
    if (status == null) {
      return false;
    }
    const e = err as Error & {
      code?: string;
      used?: number;
      limit?: number;
    };
    const owner = getOwner(res);
    track('conversion_failed', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: this.trackedAnonId(req),
      props: {
        ...this.baseFunnelProps(req, res),
        reason: `image_${e.code ?? status}`,
      },
    });
    // Pass a coded error's own code through: a single-image drop at zero AI
    // credits surfaces `ai_credits_exhausted`, not a generic conversion failure,
    // so the client renders the calm credits stop.
    const body: Record<string, unknown> = {
      code: e.code ?? 'image_conversion_failed',
      message: e.message,
    };
    if (e.used != null) {
      body.used = e.used;
    }
    if (e.limit != null) {
      body.limit = e.limit;
    }
    res.status(status).json(body);
    return true;
  }

  private async buildBatchResponse(
    ws: Workspace,
    warning: string | null = null,
    droppedImageCount = 0,
    emptyBackCount = 0,
    structureRescuedRule?: string,
    expiredNotionImageCount = 0,
    warningCode: string | null = null,
    coloredTextPageCount = 0,
    imageDropReason: string | null = null,
    blankBackCount = 0
  ): Promise<BatchUploadResponse> {
    const apkgFilenames = (await fs.promises.readdir(ws.location)).filter(
      (filename) => filename.endsWith('.apkg')
    );
    const decks = apkgFilenames.map((filename) => ({
      name: formatDeckName(filename),
      filename,
      downloadUrl: `/download/${ws.id}/${encodeURIComponent(filename)}`,
    }));
    return {
      kind: 'batch',
      workspaceId: ws.id,
      deckCount: decks.length,
      decks,
      bulkUrl: `/download/${ws.id}/bulk`,
      ...(warning ? { warning } : {}),
      ...(warningCode ? { warningCode } : {}),
      ...(droppedImageCount > 0 ? { droppedImageCount } : {}),
      ...(expiredNotionImageCount > 0 ? { expiredNotionImageCount } : {}),
      ...(coloredTextPageCount > 0 ? { coloredTextPageCount } : {}),
      ...(emptyBackCount > 0 ? { emptyBackCount } : {}),
      ...(blankBackCount > 0 ? { blankBackCount } : {}),
      ...(structureRescuedRule == null ? {} : { structureRescuedRule }),
      ...(imageDropReason == null ? {} : { imageDropReason }),
    };
  }

  private resolveAnonId(req: express.Request): string | null {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const anonId = cookies?.anon_id;
    return typeof anonId === 'string' && anonId.length > 0 ? anonId : null;
  }

  private trackedAnonId(req: express.Request): string | null {
    return analyticsAnonId(req, this.resolveAnonId(req));
  }

  // A visitor without an account who turned AI on: run the capped preview and,
  // when it produces cards, answer with them so the client can show the sample
  // and the Day Pass offer. Returns null to mean "nothing new" — the caller then
  // runs today's free conversion.
  private async runAnonymousAiPreview(
    req: express.Request,
    res: express.Response,
    files: UploadedFile[]
  ): Promise<AiPreviewUploadResponse | null> {
    if (files.length !== 1 || isImageOnlyUpload(files)) {
      return null;
    }
    const file = files[0];
    const bytes = await readUploadBytes(file);
    if (bytes == null) {
      return null;
    }
    const requestId = res.locals.requestId as string | undefined;
    const ipKey = hashIp(ipRateLimitBucket(resolveClientIp(req)));
    const outcome = await generateAnonymousAiPreview(
      {
        anonId: this.resolveAnonId(req),
        ipKey,
        filename: file.originalname,
        bytes,
        requestId,
      },
      {
        allow: (anonId, ipKey) =>
          this.aiPreviewRateLimiter.allow(anonId, ipKey),
        preview: async (filename, fileBytes, rid) => {
          const text = await extractPreviewText(
            filename,
            fileBytes,
            visitorReadOwner(ipKey)
          );
          if (text == null) {
            return [];
          }
          return generateAiPreview(text, { requestId: rid });
        },
        storeSource: (anonId, filename, fileBytes) =>
          this.storeAiPreviewSource(anonId, filename, fileBytes),
        onShown: (anonId, cardCount) => {
          track('ai_preview_shown', {
            anonymousId: analyticsAnonId(req, anonId),
            props: { ...this.baseFunnelProps(req, res), card_count: cardCount },
          });
        },
      }
    );
    if (outcome.kind === 'preview') {
      return {
        kind: 'ai_preview',
        cardCount: outcome.cards.length,
        cards: outcome.cards,
      };
    }
    // AI was asked for and the file was readable, but no sample came back.
    // Flag it so the free deck that follows tells the visitor why, rather than
    // silently dropping them to a non-AI deck.
    if (outcome.kind === 'unavailable') {
      res.locals.aiPreviewUnavailable = true;
    }
    return null;
  }

  // Keep the uploaded source for the resume, keyed to the visitor under the
  // preview namespace so the sign-up claim never matches it. Reuses the held
  // deck storage and 24h TTL; a failure throws to the caller, which still shows
  // the preview (only the later one-click resume is lost).
  private async storeAiPreviewSource(
    anonId: string,
    filename: string,
    bytes: Buffer
  ): Promise<void> {
    const storage = new StorageHandler();
    const storageKey = `held/${randomUUID()}`;
    await storage.uploadFile(storageKey, bytes);
    await this.heldDeckRepository.insert({
      storageKey,
      anonId: previewHoldKey(anonId),
      filename,
      cardCount: 0,
      cardsHeldBack: 0,
      expiresAt: new Date(Date.now() + HELD_DECK_TTL_MS),
    });
  }

  // Runs the full AI conversion of a stored preview source for an anonymous
  // pass holder. paying is true so PrepareDeck takes the Claude branch and the
  // no-account cap does not apply; anonymousPassId threads through so the credit
  // guard meters the call against the pass and fails closed on an exhausted one.
  // The visitor paid for the AI deck, so a deck the conversion built without AI
  // on spent credits is refused rather than shipped, and the hold stays. A run
  // the guard stopped after some AI cards were made still ships them: those
  // credits are spent, and a retry could only build without AI.
  async convertStoredFileWithAiForPass(
    anonymousPassId: number,
    file: UploadedFile,
    requestId: string | undefined
  ): Promise<AiPreviewConversion> {
    const settings = new CardOption({ 'claude-ai-flashcards': 'true' });
    const ws = new Workspace(true, 'fs');
    const useCase = new GeneratePackagesUseCase();
    const { packages, warnings } = await useCase.execute(
      true,
      [file],
      settings,
      ws,
      undefined,
      null,
      { requestId, anonymousPassId }
    );
    if (
      builtWithoutAiOnSpentCredits(
        warnings,
        packages.map((p) => p.engine)
      )
    ) {
      console.info('[ai-preview] resume refused: pass AI credits spent', {
        requestId,
        anonymousPassId,
        stage: 'conversion',
      });
      throw new AiCreditsExhaustedError();
    }
    const totalCards = packages.reduce((s, p) => s + (p.cardCount ?? 0), 0);
    if (totalCards === 0) {
      throw new EmptyDeckError();
    }
    const first = packages[0];
    const apkg = await ws.getFirstAPKG();
    if (!apkg) {
      throw new Error(
        `Could not produce APKG for ${first?.name ?? 'untitled'}`
      );
    }
    return { apkg, cardCount: totalCards, deckName: toText(first.name) };
  }

  // paying lifts the no-account cap; AI stays off so the rebuilt deck matches
  // the one the visitor saw held, and anonymousPassId meters anything billable
  // against the pass exactly as a re-dropped file would be.
  async convertHeldFileForPass(
    anonymousPassId: number,
    file: UploadedFile,
    cardOptions: Record<string, string>,
    requestId: string | undefined
  ): Promise<PassHeldDeckConversion> {
    const settings = new CardOption({
      ...cardOptions,
      ...CLAIM_INFERENCE_OFF,
    });
    const ws = new Workspace(true, 'fs');
    const { packages, emptyReason } =
      await new GeneratePackagesUseCase().execute(
        true,
        [file],
        settings,
        ws,
        undefined,
        null,
        { requestId, anonymousPassId }
      );
    const totalCards = packages.reduce((s, p) => s + (p.cardCount ?? 0), 0);
    if (totalCards === 0) {
      throw new EmptyDeckError(undefined, emptyReason ?? 'unknown');
    }
    const first = packages[0];
    const apkg = await ws.getFirstAPKG();
    if (!apkg) {
      throw new Error(
        `Could not produce APKG for ${first?.name ?? 'untitled'}`
      );
    }
    return { apkg, cardCount: totalCards, deckName: toText(first.name) };
  }

  private resolveSignedOutAnonId(
    req: express.Request,
    res: express.Response
  ): string | null {
    if (getOwner(res) != null) {
      return this.resolveAnonId(req);
    }
    return this.resolveAnonId(req) ?? getMintedAnonId(res);
  }

  private resolveHoldAnonId(
    req: express.Request,
    res: express.Response
  ): string | null {
    if (getOwner(res) != null || isPaying(res.locals)) {
      return null;
    }
    if (!isPartialDeliveryEligible(req.files as UploadedFile[] | undefined)) {
      return null;
    }
    return this.resolveSignedOutAnonId(req, res);
  }

  // One visitor only ever needs their latest unclaimed hold; the earlier ones
  // can never be claimed once a newer file is stored, so they are swept to keep
  // storage flat. The row goes first, guarded by claimed_at IS NULL, and only a
  // row the delete actually removed has its object deleted. A claim landing in
  // another tab between the lookup and here sets claimed_at, so that row is left
  // alone and keeps its file rather than losing it to a stale snapshot. This is
  // best-effort housekeeping: the hold the visitor just made is already stored,
  // so any failure here logs and returns rather than costing them that hold.
  // A row whose object delete returns false is left orphaned under held/ (its
  // row is already gone), so that count is logged for a storage audit.
  private async pruneSupersededHolds(
    holds: ExpiredHeldDeck[],
    storage: StorageHandler,
    requestId: string | undefined
  ): Promise<void> {
    if (holds.length === 0) {
      return;
    }
    try {
      const removedIds = await this.heldDeckRepository.deleteUnclaimedByIds(
        holds.map((hold) => hold.id)
      );
      if (removedIds.length === 0) {
        return;
      }
      const removed = new Set(removedIds);
      let orphaned = 0;
      for (const hold of holds) {
        if (removed.has(hold.id) && !(await storage.delete(hold.storageKey))) {
          orphaned += 1;
        }
      }
      if (orphaned > 0) {
        console.warn(
          '[UploadService] superseded held objects left in storage',
          {
            requestId,
            count: orphaned,
          }
        );
      }
      console.info('[UploadService] pruned superseded held decks', {
        count: removedIds.length,
      });
    } catch (error) {
      console.error('[UploadService] could not prune superseded holds', {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async holdDeckForSignup(
    req: express.Request,
    res: express.Response,
    anonId: string,
    cardCount: number,
    cardsHeldBack: number,
    singleDeckPackageName: string,
    cardsLeftOut: number,
    heldCardOptions: Record<string, string> | null,
    wordLayout: AppliedWordLayout | undefined,
    blankBackCount: number
  ): Promise<express.Response> {
    const file = (req.files as UploadedFile[])[0];
    const bytes = await readUploadBytes(file);
    if (isPlanHoldKey(anonId) || isPreviewHoldKey(anonId) || bytes == null) {
      throw new AnonymousCardCapError(
        cardCount + cardsHeldBack,
        ANONYMOUS_CARD_CAP
      );
    }
    // The anon_id cookie is client-controlled, so a script can mint a fresh id
    // per request and defeat the per-anon prune below. The per-IP daily cap is
    // the backstop: past it the visitor falls back to the limit wall instead of
    // writing another source file to storage (#4802). The IP is bucketed by /64
    // first so one IPv6 prefix cannot rotate addresses to burn the budget.
    const decision = this.holdRateLimiter.evaluate(
      hashIp(ipRateLimitBucket(resolveClientIp(req)))
    );
    if (decision === 'global') {
      console.info(
        '[UploadService] held deck throttled by global daily budget',
        { requestId: res.locals.requestId }
      );
      throw new AnonymousCardCapError(
        cardCount + cardsHeldBack,
        ANONYMOUS_CARD_CAP
      );
    }
    if (decision === 'per_key') {
      console.info('[UploadService] held deck throttled by per-IP daily cap', {
        requestId: res.locals.requestId,
      });
      throw new AnonymousCardCapError(
        cardCount + cardsHeldBack,
        ANONYMOUS_CARD_CAP
      );
    }
    const storage = new StorageHandler();
    const storageKey = `held/${randomUUID()}`;
    // The lookup and the write share one fallback: a DB error in either ends in
    // the limit wall, never a 500. The prune runs only once the hold is safely
    // stored, so it is best-effort and never converts a held deck into a wall.
    let supersededHolds: ExpiredHeldDeck[] = [];
    const passFirstArm = await passFirstArmFor(anonId);
    try {
      supersededHolds =
        await this.heldDeckRepository.findUnclaimedByAnonId(anonId);
      await storage.uploadFile(storageKey, bytes);
      await this.heldDeckRepository.insert({
        storageKey,
        anonId,
        filename: file.originalname,
        cardCount,
        cardsHeldBack,
        expiresAt: new Date(Date.now() + HELD_DECK_TTL_MS),
        passFirstArm: passFirstArm === 'off' ? null : passFirstArm,
        ...(heldCardOptions == null ? {} : { cardOptions: heldCardOptions }),
      });
    } catch (error) {
      console.error('[UploadService] could not hold the deck for signup', {
        requestId: res.locals.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new AnonymousCardCapError(
        cardCount + cardsHeldBack,
        ANONYMOUS_CARD_CAP
      );
    }
    await this.pruneSupersededHolds(
      supersededHolds,
      storage,
      res.locals.requestId
    );
    track('conversion_succeeded', {
      userId: null,
      anonymousId: analyticsAnonId(req, anonId),
      props: {
        ...this.baseFunnelProps(req, res),
        card_count_bucket: toCardCountBucket(cardCount + cardsHeldBack),
        ...(wordLayout == null
          ? {}
          : {
              word_layout: wordLayout.layout,
              word_layout_source: wordLayout.source,
              blank_backs_after: blankBackCount > 0,
            }),
        card_limit_partial: true,
        cards_held_back: cardsHeldBack,
        ...(cardsLeftOut > 0 ? { cards_left_out: cardsLeftOut } : {}),
        held: true,
        ...passFirstArmProps(passFirstArm),
      },
    });
    const totalCards = cardCount + cardsHeldBack;
    const dayPassCard = totalCards > MONTHLY_CARD_LIMIT;
    const cookieMinted = this.resolveAnonId(req) == null;
    if (cookieMinted) {
      console.info('[UploadService] held deck under a just-minted anon id', {
        requestId: res.locals.requestId,
      });
    }
    const body: HeldUploadResponse = {
      kind: 'held',
      cardCount,
      cardsHeldBack,
      totalCards,
      deckName:
        singleDeckPackageName.length > 0
          ? toText(singleDeckPackageName).replace(/\.apkg$/i, '')
          : toText(path.parse(file.originalname).name),
      savedForHours: HELD_DECK_TTL_MS / HOUR_MS,
      ...(dayPassCard ? { dayPassCard: true } : {}),
      ...(cookieMinted ? { cookieMinted: true } : {}),
      ...(passFirstArm === 'off' ? {} : { passFirstArm }),
    };
    return res.status(200).json(body);
  }

  // A signed-in free user whose upload was cut to their remaining monthly
  // allowance still gets the cards that fit; the source file is held so the
  // full deck can be built once they pay, without uploading it again. A
  // failure here never costs them the partial deck, only the later claim.
  private async holdDeckForPlan(
    req: express.Request,
    res: express.Response,
    owner: string,
    cardCount: number,
    cardsHeldBack: number
  ): Promise<Date | null> {
    const file = (req.files as UploadedFile[] | undefined)?.[0];
    if (file == null) {
      return null;
    }
    return this.holdFileForPlan({
      file,
      owner,
      cardCount,
      cardsHeldBack,
      resolvedCardOptions: req.body,
      requestId: res.locals.requestId,
      source: res.locals.mcp_auth === true ? 'mcp' : null,
    });
  }

  // A connector call at the monthly limit with no free cards left builds no
  // deck at all, so the whole source is saved for a plan. Returns when the
  // hold expires, or null when it could not be saved.
  async holdConnectorDeckForPlan(
    owner: string,
    file: HeldSourceFile,
    cardCount: number,
    cardOptions: Record<string, unknown>,
    requestId: string | undefined
  ): Promise<Date | null> {
    return this.holdFileForPlan({
      file,
      owner,
      cardCount: 0,
      cardsHeldBack: cardCount,
      resolvedCardOptions: cardOptions,
      requestId,
      source: 'mcp',
    });
  }

  async hasConnectorPlanHold(owner: string): Promise<boolean> {
    const hold = await this.heldDeckRepository.findNewestClaimable(
      planHoldKey(owner),
      new Date()
    );
    return hold != null;
  }

  // A connector deck cut to the cards that fit builds outside the upload, so
  // its whole source is saved here the way a cut upload's is.
  async holdConnectorPartForPlan(
    owner: string,
    file: HeldSourceFile,
    cardsDelivered: number,
    cardsHeldBack: number,
    cardOptions: Record<string, unknown>,
    requestId: string | undefined
  ): Promise<Date | null> {
    return this.holdFileForPlan({
      file,
      owner,
      cardCount: cardsDelivered,
      cardsHeldBack,
      resolvedCardOptions: cardOptions,
      requestId,
      source: 'mcp',
    });
  }

  // An owner keeps at most MAX_PLAN_HOLDS waiting plan holds. The newest deck
  // always wins: once it is stored, the oldest waiting ones past the cap go,
  // so a failed upload or insert never costs an old deck. Eviction is
  // best-effort, and the TTL sweep bounds whatever a failure leaves behind.
  private async evictOldestPlanHolds(
    owner: string,
    keptId: number,
    storage: StorageHandler,
    requestId: string | undefined
  ): Promise<void> {
    try {
      const waiting = await this.heldDeckRepository.findClaimable(
        planHoldKey(owner),
        new Date(),
        PLAN_HOLD_EVICTION_SCAN
      );
      const evicted = waiting
        .slice(MAX_PLAN_HOLDS)
        .filter((hold) => hold.id !== keptId)
        .map((hold) => ({
          id: hold.id as number,
          storageKey: hold.storage_key,
        }));
      await this.pruneSupersededHolds(evicted, storage, requestId);
    } catch (error) {
      console.error('[UploadService] could not evict old plan holds', {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async holdFileForPlan(hold: {
    file: HeldSourceFile;
    owner: string;
    cardCount: number;
    cardsHeldBack: number;
    resolvedCardOptions: unknown;
    requestId: string | undefined;
    source: HeldDeckSource | null;
  }): Promise<Date | null> {
    const { file, owner, requestId } = hold;
    try {
      const bytes = await readUploadBytes(file);
      if (bytes == null) {
        return null;
      }
      const expiresAt = new Date(Date.now() + PLAN_HOLD_TTL_MS);
      const storage = new StorageHandler();
      const storageKey = `held/${randomUUID()}`;
      await storage.uploadFile(storageKey, bytes);
      const stored = await this.heldDeckRepository.insert({
        storageKey,
        anonId: planHoldKey(owner),
        filename: file.originalname,
        cardCount: hold.cardCount,
        cardsHeldBack: hold.cardsHeldBack,
        expiresAt,
        cardOptions: allowedHeldCardOptions(hold.resolvedCardOptions),
        source: hold.source,
      });
      await this.evictOldestPlanHolds(
        owner,
        stored.id as number,
        storage,
        requestId
      );
      return expiresAt;
    } catch (error) {
      console.error('[UploadService] could not hold the deck for a plan', {
        requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  // The claim runs the same single-file conversion a signed-in sync upload
  // runs: the free monthly limit (and its partial truncation), the uploads
  // row, and incrementCardUsage all happen the normal way, so the claimed
  // deck lands in My decks and counts against the new account's allowance.
  // A previewCap (the pass-first sign-up claim) cuts the deck further and
  // saves the source as a plan hold, so a pass releases the rest later.
  async convertHeldFileForOwner(
    owner: string,
    file: UploadedFile,
    paying: boolean,
    source: UploadSource | null,
    requestId: string | undefined,
    heldCardOptions: unknown,
    options?: { previewCap: number; heldCards: number }
  ): Promise<{
    downloadKey: string;
    cardCount: number;
    cardsHeldBack: number;
    cardsLeftOut: number;
    deckName: string;
    heldForPlan?: boolean;
  }> {
    const body = {
      ...(await this.resolveCardOptionInput(
        owner,
        allowedHeldCardOptions(heldCardOptions) ?? {}
      )),
      ...CLAIM_INFERENCE_OFF,
    };
    const settings = new CardOption(body as { [key: string]: string });
    if (settings.n2aBasic == null) {
      await this.settingsRepository.attachCustomTemplates(owner, settings);
    }
    const ws = new Workspace(true, 'fs');
    const ownerNumeric = Number(owner);
    const ownerId =
      Number.isFinite(ownerNumeric) && ownerNumeric > 0 ? ownerNumeric : null;
    const knownGuids = await this.loadKnownGuids(ownerId);
    const uploadIdentity = await this.loadUploadIdentityLedger(ownerId);
    const existingCardFingerprints = await this.loadExistingCardFingerprints(
      ownerId,
      settings,
      paying
    );

    let cardLimit: number | undefined;
    let deckCardCap: number | null = null;
    if (!paying) {
      const { remaining, deckCap } = cardAllowanceFor(
        await this.usersRepository.getCardUsage(owner)
      );
      if (remaining > 0) {
        cardLimit =
          options == null ? remaining : Math.min(remaining, options.previewCap);
        deckCardCap = options == null ? deckCap : null;
      } else if (options != null) {
        // No free cards left: save the deck for a pass, then refuse at the
        // monthly limit before building a deck that would be thrown away.
        await this.holdFileForPlan({
          file,
          owner,
          cardCount: 0,
          cardsHeldBack: options.heldCards,
          resolvedCardOptions: body,
          requestId,
          source: null,
        });
        await new CheckMonthlyCardLimitUseCase(this.usersRepository).execute({
          userId: owner,
          candidateCardCount: options.heldCards,
          isPaying: false,
        });
      }
    }

    const useCase = new GeneratePackagesUseCase();
    const { packages, cardFingerprints, cardsHeldBack, emptyReason } =
      await useCase.execute(paying, [file], settings, ws, undefined, ownerId, {
        knownGuids,
        uploadIdentity,
        existingCardFingerprints,
        requestId,
        ...(cardLimit != null ? { cardLimit } : {}),
      });
    this.recordIssuedGuids(packages, ownerId, settings);
    this.recordUploadIdentityMetric(packages, ownerId);
    this.recordCardFingerprints(ownerId, cardFingerprints);

    const totalCards = packages.reduce((s, p) => s + (p.cardCount ?? 0), 0);
    if (totalCards === 0) {
      throw new EmptyDeckError(undefined, emptyReason ?? 'unknown');
    }

    await new CheckMonthlyCardLimitUseCase(this.usersRepository).execute({
      userId: owner,
      candidateCardCount: totalCards,
      isPaying: paying,
    });

    const first = packages[0];
    const apkg = await ws.getFirstAPKG();
    if (!apkg) {
      throw new Error(
        `Could not produce APKG for ${first?.name ?? 'untitled'}`
      );
    }
    const deckName = toText(first.name);
    const downloadKey = await this.persistSyncDeck(
      owner,
      deckName,
      apkg,
      source,
      requestId,
      {
        droppedImageCount: 0,
        imageDropReason: null,
        ...((cardsHeldBack ?? 0) > 0 ? { cardsHeldBack } : {}),
      }
    );
    if (downloadKey == null) {
      throw new Error('Could not persist the claimed deck');
    }
    await this.usersRepository.incrementCardUsage(Number(owner), totalCards);
    const heldBack = cardsHeldBack ?? 0;
    const cardsLeftOut = packages.reduce(
      (sum, p) => sum + (p.cardsLeftOut ?? 0),
      0
    );
    if (paying) {
      return {
        downloadKey,
        cardCount: totalCards,
        cardsHeldBack: heldBack,
        cardsLeftOut,
        deckName,
      };
    }
    // A free claim cut at the preview or at the cards left this month keeps
    // the answered rest as a plan hold, so a pass releases it without a
    // re-upload.
    const heldForPlan =
      heldBack > 0 &&
      (await this.holdFileForPlan({
        file,
        owner,
        cardCount: totalCards,
        cardsHeldBack: heldBack,
        resolvedCardOptions: body,
        requestId,
        source: null,
      })) != null;
    return {
      downloadKey,
      cardCount: totalCards,
      cardsHeldBack: heldBack,
      cardsLeftOut,
      deckName,
      heldForPlan,
      ...(heldBack > 0 && deckCardCap != null ? { deckCardCap } : {}),
    };
  }

  // A connector deck with subdecks is held as its card list, so the claim
  // builds it the way create_deck does and keeps each card in its subdeck.
  async convertHeldCardListForOwner(
    owner: string,
    file: UploadedFile,
    paying: boolean,
    requestId: string | undefined
  ): Promise<{
    downloadKey: string;
    cardCount: number;
    cardsHeldBack: number;
    cardsLeftOut: number;
    deckName: string;
  }> {
    const cardList = readSubdeckCardList(file);
    if (cardList == null) {
      throw new EmptyDeckError(undefined, 'unknown');
    }
    const cardCount = cardList.cards.length;
    await new CheckMonthlyCardLimitUseCase(this.usersRepository).execute({
      userId: owner,
      candidateCardCount: cardCount,
      isPaying: paying,
    });
    const apkg = await exportSubdeckApkg(
      cardList.title,
      groupCardsBySubdeck(cardList.title, cardList.cards),
      { isFree: !paying }
    );
    const deckName = getDeckFilename(cardList.title);
    const downloadKey = await this.persistSyncDeck(
      owner,
      deckName,
      apkg,
      null,
      requestId
    );
    if (downloadKey == null) {
      throw new Error('Could not persist the claimed deck');
    }
    await this.usersRepository.incrementCardUsage(Number(owner), cardCount);
    return {
      downloadKey,
      cardCount,
      cardsHeldBack: 0,
      cardsLeftOut: 0,
      deckName,
    };
  }

  private resolveSignupOrigin(req: express.Request): string | null {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    return parseFirstTouch(cookies?.first_touch).signupOrigin;
  }

  private resolvePersistedSource(req: express.Request): UploadSource | null {
    const body = req.body as Record<string, unknown> | undefined;
    return validateUploadSource(body?.source);
  }

  respondToBrokenUpload(
    req: express.Request,
    res: express.Response,
    error: Error
  ): void {
    const clientLeft = req.aborted || res.writableEnded || res.destroyed;
    const uploadError = (error as { code?: unknown }).code ?? error.name;
    // A failed disk write (ENOSPC, EACCES, EMFILE) is our fault, not a
    // broken upload, so it answers 500 and does not blame the connection.
    if (SERVER_WRITE_ERRORS.has(String(uploadError))) {
      console.error('[upload] could not store the upload', {
        requestId: res.locals.requestId,
        uploadError,
        message: error.message,
      });
      this.trackUploadFailed(req, res, 'upload_store_failed', {
        upload_error: String(uploadError),
      });
      if (!clientLeft) {
        res.status(500).json({
          code: 'unknown',
          message:
            'Something went wrong on our end saving your upload. Try again in a minute, or email support@2anki.net.',
        });
      }
      return;
    }
    const progress = readUploadStreamProgress(req);
    console.warn('[upload] upload stream ended with an error', {
      requestId: res.locals.requestId,
      uploadError,
      message: error.message,
      files: Array.isArray(req.files) ? req.files.length : 0,
      clientLeft,
      ...progress,
    });
    if (clientLeft) {
      this.trackUploadFailed(req, res, 'client_left', {
        upload_error: String(uploadError),
        declared_bytes: progress.contentLength,
        bytes_received: progress.bytesReceived,
        elapsed_ms: progress.elapsedMs,
        files_started: progress.filesStarted,
      });
      return;
    }
    this.trackUploadFailed(req, res, 'upload_incomplete', {
      upload_error: String(uploadError),
    });
    const batch = Array.isArray(req.files) && req.files.length > 1;
    res.status(400).json({
      code: 'upload_incomplete',
      message: batch
        ? 'Your upload didn’t finish, so there was nothing to convert. Upload the files again, a few at a time.'
        : 'Your upload didn’t finish, so there was nothing to convert. Upload the file again.',
    });
  }

  private async trackEmptyDeck(
    req: express.Request,
    res: express.Response,
    err: EmptyDeckError
  ): Promise<void> {
    const owner = getOwner(res);
    track('conversion_failed', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: this.trackedAnonId(req),
      props: {
        ...this.baseFunnelProps(req, res),
        reason: 'empty_deck',
        empty_reason: err.reason,
        rescue_offered: err.rescueCandidates.map((c) => c.rule),
        ...(await emptyTextLineShape(req.files as UploadedFile[] | undefined)),
      },
    });
  }

  private trackUploadFailed(
    req: express.Request,
    res: express.Response,
    reason: string,
    extraProps: Record<string, unknown> = {}
  ): void {
    const owner = getOwner(res);
    track('conversion_failed', {
      userId: owner != null ? Number(owner) : null,
      anonymousId: this.trackedAnonId(req),
      props: { ...this.baseFunnelProps(req, res), reason, ...extraProps },
    });
  }

  // MCP calls arrive as a synthetic request that reads as a web upload, so
  // only res.locals can mark them; web-only rates leave them out (#5057).
  private baseFunnelProps(
    req: express.Request,
    res: express.Response
  ): Record<string, unknown> {
    return {
      source: this.resolveUploadSource(req),
      input_format: uploadInputFormat(req.files as UploadedFile[] | undefined),
      signup_origin: this.resolveSignupOrigin(req),
      ...(res.locals?.mcp_auth === true ? { entry: 'mcp' } : {}),
    };
  }

  private pdfPageCountProps(
    packages: { pdfPageCount?: number }[]
  ): { page_count_bucket: string } | Record<string, never> {
    const totalPages = packages.reduce(
      (sum, p) => sum + (p.pdfPageCount ?? 0),
      0
    );
    if (totalPages <= 0) return {};
    return { page_count_bucket: toPageCountBucket(totalPages) };
  }

  private resolveUploadSource(
    req: express.Request
  ): UploadSource | 'upload' | 'google_drive' {
    const explicit = this.resolvePersistedSource(req);
    if (explicit != null) return explicit;
    if (req.path?.includes('google_drive')) return 'google_drive';
    if (req.path?.includes('dropbox')) return 'dropbox';
    return 'upload';
  }
}

export default UploadService;
