import {
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import ArrowLeftIcon from '../../../../components/icons/ArrowLeftIcon';
import { appendSavedCardSettings } from '../../../../lib/upload/savedCardSettings';
import { purchaseConflictMessage } from '../../../../lib/checkout/purchaseConflictMessage';
import { createPortal, flushSync } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  classifyUploadError,
  ErrorHandlerType,
} from '../../../../components/errors/helpers/getErrorMessage';
import { UploadErrorDetail } from '../../../../components/ThrowawayEmailPhotoNotice/ThrowawayEmailPhotoNotice';
import {
  IosAppLink,
  isTooLargeUploadCode,
} from '../../../../components/IosAppLink/IosAppLink';
import handleRedirect from '../../../../lib/handleRedirect';
import {
  aiProviderCompany,
  currentAiProviderId,
  offeredAiProviderIds,
  type AiProviderId,
} from '../../../../lib/aiProvider/aiProviders';
import {
  aiProviderSaveSettled,
  aiProviderSaving,
} from '../../../../lib/aiProvider/aiProviderSave';
import {
  getStoredPassToken,
  storePassToken,
  storedCardOptions,
} from '../../../../lib/anonymousPass';
import {
  aiPreviewCheckoutMarked,
  clearAiPreviewCheckout,
} from '../../../../components/AiPreviewGate/aiPreviewCheckout';
import type { UploadErrorBody } from '../../../../types/UploadErrorBody';
import type UserUpload from '../../../../lib/interfaces/UserUpload';
import getAcceptedContentTypes, {
  ACCEPTED_EXTENSIONS,
} from '../../helpers/getAcceptedContentTypes';
import { extractErrorMessage } from '../../helpers/extractErrorMessage';
import {
  applyConversionSuccess,
  AI_CREDITS_WARNING_CODE,
  displayedUploadWarning,
  recoveryDownloadUrl,
  singleDeckName,
  type ConversionSuccessHandlers,
} from './uploadResponse';
import { LastDeckOffer } from './LastDeckOffer';
import { LastDeckGoneNotice } from './LastDeckGoneNotice';
import {
  browserSessionForGuestRecord,
  dismissLastDeckGoneAtSignIn,
  isThisBrowserSession,
  keepLastDeck,
} from '../../../../lib/upload/lastDeck';
import {
  reportUploadZoneActivity,
  zoneActivityOf,
} from '../../../../lib/upload/uploadZoneActivity';
import {
  GIFT_SWITCH_FIELD,
  readGiftHandoff,
  type GiftHandoff,
} from '../../../../lib/aiGift/giftHandoff';
import { giftOfferOf } from '../../../../lib/backend/aiGift';
import {
  AI_CHOICE_AT_KEY,
  applyStoredAiChoice,
} from '../../../../lib/data_layer/aiChoice';
import {
  aiSessionProvider,
  aiSwitchMarker,
} from '../../../../lib/data_layer/aiConsent';
import { BuyCreditsButton } from '../../../../components/BuyCreditsButton/BuyCreditsButton';
import { SessionCta } from '../../../../components/SessionCta/SessionCta';
import { InAppBrowserNotice } from '../../../../components/InAppBrowserNotice/InAppBrowserNotice';
import { getDownloadFileName } from '../../../DownloadsPage/helpers/getDownloadFileName';
import { ImageDropNotice } from '../../../DownloadsPage/components/ImageDropNotice';
import { EmptyBackNotice } from '../../../DownloadsPage/components/EmptyBackNotice';
import { CherrySkippedNotice } from '../../../DownloadsPage/components/CherrySkippedNotice';
import { ColorFlattenedNotice } from '../../../DownloadsPage/components/ColorFlattenedNotice';
import { StructureRescuedNotice } from '../../../DownloadsPage/components/StructureRescuedNotice';
import { ThinDeckNotice } from '../../../DownloadsPage/components/ThinDeckNotice';
import type { ThinDeckReason } from '../../../DownloadsPage/helpers/getThinDeckSignal';
import { ConversionResult } from '../../../DownloadsPage/components/ConversionResult/ConversionResult';
import { OverSplitNotice } from './OverSplitNotice';
import { FoldedTogglesNotice } from './FoldedTogglesNotice';
import { saveValueInLocalStorage } from '../../../../lib/data_layer/saveValueInLocalStorage';
import { getEmptyDeckChatPrompt } from '../../helpers/getEmptyDeckChatPrompt';
import {
  describeEmptyReading,
  formatCount,
} from '../../helpers/describeEmptyReading';
import type { RescueRule } from '../../../../lib/upload/isRescueCandidate';
import { useDrag } from '../../../../lib/hooks/useDrag';
import { usePassPrices } from '../../../../lib/hooks/usePassPrices';
import { useScreenAwake } from './hooks/useScreenAwake';
import { useUploadFormState } from './hooks/useUploadFormState';
import { useUploadProgress } from './hooks/useUploadProgress';
import { isUploadCancelled, sendUpload } from './helpers/sendUpload';
import {
  UPLOAD_TIME_LIMIT_SECONDS,
  type UploadProgressView,
} from './helpers/uploadProgressView';
import {
  useFileValidation,
  trackValidationShown,
  type FileValidationResult,
} from './hooks/useFileValidation';
import { useDropboxChooser, type DropboxFile } from './hooks/useDropboxChooser';
import { useGooglePicker, type GoogleDriveFile } from './hooks/useGooglePicker';
import { UploadSourceChips, type UploadSource } from './UploadSourceChips';
import { getStaleSourceState } from './helpers/getStaleSourceState';
import { FeedbackWidget } from '../../../../components/FeedbackWidget/FeedbackWidget';
import { isPayingUser } from '../../../../components/NavigationBar/helpers/getPlanLabel';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import { hasSessionHint } from '../../../../lib/sessionHint';
import {
  useCardUsage,
  CARD_USAGE_QUERY_KEY,
} from '../../../../lib/hooks/useCardUsage';
import {
  formatCardReset,
  useCardReset,
} from '../../../../lib/limits/CardMonth';
import { getCardUsage } from '../../../../lib/backend/getCardUsage';
import {
  AI_CREDITS_QUERY_KEY,
  type AiCreditsRead,
  useAiCredits,
  useAiCreditsRead,
} from '../../../../lib/hooks/useAiCredits';
import {
  AI_GIFT_QUERY_KEY,
  useAiGiftFromHeader,
} from '../../../../lib/hooks/useAiGift';
import { get2ankiApi } from '../../../../lib/backend/get2ankiApi';
import { fireAnalyticsEvent } from '../../../../lib/analytics/fireAnalyticsEvent';
import { track } from '../../../../lib/analytics/track';
import {
  uploadFileFormat,
  uploadSubmittedProps,
  type UploadTrigger,
} from '../../../../lib/analytics/uploadSubmitted';
import {
  FILE_INPUT_FIELD,
  UPLOAD_PAGE_FIELD,
  uploadPageOf,
  type FileInput,
  type UploadPage,
} from '../../../../lib/analytics/uploadEntry';
import {
  isLargeUpload,
  reportClientError,
} from '../../../../lib/reportClientError';
import { UserNotice } from '../../../../lib/errors/UserNotice';
import { snapshotUploadBody, UnreadableFileError } from './assertFilesReadable';
import { dropWaitDelays } from './dropWaitPlan';
import {
  forgetPdfFallback,
  mayNeedPdfQuestion,
  PDF_FALLBACK_OPTION,
  readPdfChoicePrompt,
  readRememberedPdfFallback,
  rememberPdfFallback,
  visitorPdfFallback,
  type PdfFallbackMode,
  type PdfFallbackReason,
} from '../../../../lib/upload/pdfFallback';
import {
  ASK_WORD_LAYOUT_FIELD,
  asksWordLayout,
  isSpreadsheetName,
  readWordLayoutPrompt,
  WORD_LAYOUT_AS_IS,
  WORD_LAYOUT_OPTION,
  WORD_LAYOUT_PICK_FIELD,
  type WordLayoutPick,
  type WordLayoutPrompt,
  type WordLayoutRule,
  preselectedWordLayout,
} from '../../../../lib/upload/wordLayout';
import { saveWordLayoutPreference } from '../../../../lib/data_layer/userPreferencesSync';
import WordLayoutPicker, { wordLayoutLabelKey } from './WordLayoutPicker';
import {
  HANDOFF_PHOTOS_STATE_KEY,
  HANDOFF_SKIPPED_STATE_KEY,
  isHeicPhoto,
  photosFromUpload,
  type UploadPhotos,
} from '../../../../lib/photos/photosFromUpload';
import ChatPanel from '../../../../components/ChatPanel/ChatPanel';
import { CreateAccountNotice } from '../../../../components/CreateAccountNotice/CreateAccountNotice';
import {
  AnonymousPartialGate,
  hasAnonIdCookie,
  isHeldDeckCookieLost,
} from '../../../../components/AnonymousPartialGate/AnonymousPartialGate';
import { AiPreviewGate } from '../../../../components/AiPreviewGate/AiPreviewGate';
import { MonthlyLimitPartialOffer } from '../../../../components/MonthlyLimitPartialOffer/MonthlyLimitPartialOffer';
import { PassFirstOffer } from '../../../../components/PassFirstOffer/PassFirstOffer';
import { PastDueNotice } from '../../../../components/PastDueNotice/PastDueNotice';
import {
  ANONYMOUS_CARD_CAP,
  FREE_MONTHLY_CARDS,
} from '../../../LimitPage/LimitWall';
import { resolveSuccessOffer } from '../../../../lib/promo/resolveSuccessOffer';
import formStyles from './UploadForm.module.css';
import DocsLink from './DocsLink';
import sharedStyles from '../../../../styles/shared.module.css';
import {
  collectDroppedEntries,
  hasDirectoryEntry,
  FolderEmptyError,
  FolderTooBigError,
} from './helpers/collectDroppedEntries';
import { zipDroppedFiles } from './helpers/zipDroppedEntries';
import {
  findRecoveredClaudeResend,
  findRecoveredUpload,
  serverDateMs,
} from './helpers/findRecoveredUpload';
import { joinLiveSentences } from './helpers/joinLiveSentences';
import {
  largestFileName,
  oversizedUploadStepKey,
} from './helpers/oversizedUploadStep';
import {
  HANDOFF_FILE_STATE_KEY,
  readHandoffFile,
} from '../../../../lib/deckUpload/deckUploadAnswer';
import {
  getPendingUploadStore,
  withinStorableSize,
  type PendingUpload,
} from '../../../../lib/upload/pendingUpload';
import {
  PDF_UNLOCK_MAX_BYTES,
  UPLOAD_FILE_FREE_MAX_BYTES,
  UPLOAD_FILE_PAYING_MAX_BYTES,
  findOversizedFile,
  megabytesLabel,
} from '../../../../lib/upload/uploadSizeLimits';

import type {
  ZoneState,
  LockedPdfInfo,
  LimitInfo,
} from './hooks/useUploadFormState';
import {
  monthlyLimitCopy,
  monthlyLimitRefusalFromSearch,
  monthlyLimitWallPath,
} from '../../../../lib/limits/monthlyLimitRefusal';
import { isImeComposing } from '../../../../lib/keyboard/isImeComposing';

interface UploadFormProps {
  setErrorMessage: ErrorHandlerType;
  aiOn?: boolean;
  sample?: boolean;
  onPassDeckStarted?: () => void;
  holdChosenFiles?: (files: File[]) => boolean;
  deckHeadingLevel?: 2 | 3;
  idleNotesTarget?: HTMLElement | null;
  onConvertingChange?: (converting: boolean) => void;
}

const REJECTED_FALLBACK =
  'The server rejected the upload. Try again or email support@2anki.net.';
const NETWORK_FALLBACK =
  "Couldn't upload your file. Check your connection and try again.";
const REATTACH_FILENAME_KEY = 'upload_pending_filename';
const RETRY_KEEPS_AI_CHOICE = ['claude-ai-flashcards', 'pdf-page-pairs'];
// React Query holds a read while the browser says it is offline and pauses
// a failed read's retries in a hidden tab, so a resend never waits on the
// account read longer than this.
const ACCOUNT_READ_CAP_MS = 2000;

function clearPendingUpload(): void {
  globalThis.sessionStorage?.removeItem(REATTACH_FILENAME_KEY);
  void getPendingUploadStore().clear();
}

type ResumeOffer =
  | { kind: 'continue'; upload: PendingUpload }
  | { kind: 'reattach'; filename: string };
const CHECKOUT_CLAIM_RETRIES = 5;
const CHECKOUT_CLAIM_RETRY_MS = 3000;
const RETRY_BUILDING_AFTER_MS = 1000;

function isLimitRedirect(url: URL): boolean {
  return (
    url.pathname === '/limit' ||
    url.searchParams.get('error') === 'upload_limit_exceeded'
  );
}

function isAnonymousLimit(url: URL): boolean {
  return url.searchParams.get('kind') === 'anonymous';
}

// The pass-first wall states the deck's real size, so it keeps the card count
// the server put on the redirect.
function anonymousLimitPath(url: URL, passFirst: boolean): string {
  const cards = url.searchParams.get('cards');
  if (!passFirst || cards == null || !/^\d+$/.test(cards)) {
    return '/limit?kind=anonymous';
  }
  return `/limit?kind=anonymous&cards=${cards}`;
}

function getLimitKind(url: URL): 'file_size' | 'card_count' {
  return url.searchParams.get('kind') === 'card_count'
    ? 'card_count'
    : 'file_size';
}

function monthlyLimitOnRedirect(
  url: URL,
  kind: 'file_size' | 'card_count'
): LimitInfo['monthlyLimit'] {
  return kind === 'card_count'
    ? monthlyLimitRefusalFromSearch(url.searchParams)
    : null;
}

function getCardLimitDescriptionKey(
  context: 'anonymous' | 'logged_in'
): string {
  if (context === 'anonymous') return 'upload.limit.descCardsAnon';
  return 'upload.limit.descCardsUser';
}

function getFileLimitUpgradeKey(context: 'anonymous' | 'logged_in'): string {
  if (context === 'anonymous') return 'upload.limit.upgradeFileAnon';
  return 'upload.limit.upgradeFileUser';
}

function decodeFilename(filename: string | null): string | null {
  if (filename == null) return filename;
  try {
    return decodeURIComponent(filename);
  } catch {
    return filename;
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PROGRESS_SLOW_AFTER_MS = 2000;

function isNetworkThrownError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && /fetch|network/i.test(error.message))
  );
}

function toFriendlyThrownError(error: unknown): UploadErrorBody {
  if (isNetworkThrownError(error)) {
    return { code: 'unknown', message: NETWORK_FALLBACK };
  }
  if (error instanceof Error)
    return { code: 'unknown', message: error.message };
  return { code: 'unknown', message: REJECTED_FALLBACK };
}

// The status lets reportClientError skip a 4xx; the body rides in the message
// so the ops export says why the claim failed instead of the generic copy.
function claimFailure(status: number, error: UploadErrorBody | null): Error {
  return Object.assign(
    new Error(
      `Held deck claim failed (HTTP ${status}): ${error?.message ?? 'no body'}`
    ),
    { status, code: error?.code }
  );
}

// A Map, not an object literal: the rule comes off the network, and an
// object lookup with a prototype key would hand back a Function.
const RESCUE_LABEL_KEYS = new Map<RescueRule, string>([
  ['columns', 'rescueColumns'],
  ['heading', 'rescueHeading'],
  ['quote', 'rescueQuote'],
  ['numbered', 'rescueNumbered'],
  ['bullets', 'rescueBullets'],
  ['guess', 'rescueGuess'],
  ['paragraphs', 'rescueParagraphs'],
]);

function toPageBucket(pageCount: number): string {
  if (pageCount <= 0) return 'unknown';
  if (pageCount <= 10) return '1-10';
  if (pageCount <= 50) return '11-50';
  return '51+';
}

const NO_TEXT_PDF_CHOICE_COPY = {
  title: 'upload.form.pdfChoiceTitleNoText',
  body: 'upload.form.pdfChoiceBodyNoText',
};

// A Map for the same reason as RESCUE_LABEL_KEYS: the reason comes off the
// network.
const PDF_CHOICE_COPY = new Map<
  PdfFallbackReason,
  { title: string; body: string }
>([
  [
    'locked',
    {
      title: 'upload.form.pdfChoiceTitleLocked',
      body: 'upload.form.pdfChoiceBodyLocked',
    },
  ],
  ['no_text', NO_TEXT_PDF_CHOICE_COPY],
  [
    'over_split',
    {
      title: 'upload.form.pdfChoiceTitleOverSplit',
      body: 'upload.form.pdfChoiceBodyOverSplit',
    },
  ],
]);

// A rate limit and a wrong password both leave the person at the password
// prompt. Any other failure with a message ends the unlock: retyping the
// password cannot change it.
async function unlockCannotContinue(response: Response): Promise<boolean> {
  if (response.status === 429) return false;
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (body?.error === 'needs_password') return false;
  return typeof body?.message === 'string' && body.message.trim().length > 0;
}

// A locked PDF inside a zip has no file of its own to send back with the
// password, so it gets no prompt.
function findLockedPdf(files: File[], lockedName: unknown): File | undefined {
  const named = files.find((file) => file.name === lockedName);
  if (named != null) return named;
  if (files.some((file) => /\.zip$/i.test(file.name))) return undefined;
  return files.find((file) => /\.pdf$/i.test(file.name));
}

const FILE_TOO_LARGE: UploadErrorBody = {
  code: 'too_large',
  message: 'This file is too large to convert in one go.',
};

function zoneStateForUploadError(
  message: UploadErrorBody
): 'emptyDeck' | 'imageOnly' | 'error' {
  if (message.code === 'image_only_no_text') {
    return 'imageOnly';
  }
  if (
    message.code === 'empty_export' ||
    message.code === 'markdown_likely_lossy'
  ) {
    return 'emptyDeck';
  }
  return 'error';
}

function buildFormData(form: HTMLFormElement): FormData {
  const formData = new FormData(form);
  appendSavedCardSettings(formData);
  return formData;
}

function uploadErrorNotice(
  code: 'worker_timeout' | 'nested_too_deeply' | 'too_large',
  t: (key: string) => string
): string {
  return `${t(`errors:upload.${code}.title`)} ${t(`errors:upload.${code}.detail`)}`;
}

function isUnreadableContentCode(
  code: string | null | undefined
): code is 'nested_too_deeply' | 'too_large' {
  return code === 'nested_too_deeply' || code === 'too_large';
}

// The next step to show when an AI-preview resume did not return a deck. A pass
// is active either way, so the message always points somewhere useful.
function resumeNoticeFor(
  status: number,
  code: string | null,
  t: (key: string) => string
): string {
  if (status === 404 || status === 410) {
    return t('aiPreview:resumeActiveDropAgain');
  }
  if (status === 402) {
    return t('aiPreview:resumeOutOfCredits');
  }
  if (status === 400 && code === 'claude_refusal') {
    return t('aiPreview:resumeDeclined');
  }
  if (status === 400 && code === 'worker_timeout') {
    return uploadErrorNotice(code, t);
  }
  if (status === 400) {
    return t('aiPreview:resumeEmpty');
  }
  return t('aiPreview:resumeError');
}

async function passDeckErrorCode(
  response: Response | null
): Promise<string | null> {
  try {
    const body = (await response?.json()) as { code?: unknown } | undefined;
    return typeof body?.code === 'string' ? body.code : null;
  } catch {
    return null;
  }
}

function resumeStatusLine(
  phase: PassDeckPhase,
  aiPreviewPending: boolean,
  t: (key: string) => string
): string {
  if (phase === 'confirming') return t('anonymousPass:confirming');
  if (phase === 'ai' && aiPreviewPending) return t('aiPreview:resuming');
  return t('anonymousPass:checking');
}

function heldClaimNoticeFor(
  status: number,
  code: string | null,
  t: (key: string) => string
): string {
  if (status === 403) {
    return t('anonymousPass:paymentConfirming');
  }
  if (status === 404 || status === 410) {
    return t('anonymousPass:activeDropAgain');
  }
  if (status === 400 && code === 'worker_timeout') {
    return uploadErrorNotice(code, t);
  }
  if (status === 400 && isUnreadableContentCode(code)) {
    return uploadErrorNotice(code, t);
  }
  if (status === 400) {
    return t('aiPreview:resumeEmpty');
  }
  return t('anonymousPass:claimError');
}

type PassDeckPhase = 'held' | 'confirming' | 'ai';

interface PassDeckResult {
  response: Response | null;
  phase: 'held' | 'ai';
  status: number;
}

const HELD_REQUEST_FAILED = 0;

function heldRequestFailed(heldStatus: number): boolean {
  return heldStatus === HELD_REQUEST_FAILED || heldStatus >= 500;
}

function triesPreviewAfter(heldStatus: number): boolean {
  return (
    heldStatus === 404 || heldStatus === 410 || heldRequestFailed(heldStatus)
  );
}

function previewAnswered(status: number): boolean {
  return status === 200 || status === 400 || status === 402;
}

async function requestHeldDeck(passToken: string): Promise<Response | null> {
  try {
    return await get2ankiApi().claimHeldDeckWithPass(
      passToken,
      storedCardOptions()
    );
  } catch {
    return null;
  }
}

// A retry Stripe still refuses answers in well under a second, so the status
// line moves back to checking the pass only once the retry is clearly the
// deck being built.
async function retryHeldDeck(
  passToken: string,
  onPhase: (phase: PassDeckPhase) => void
): Promise<Response | null> {
  const showChecking = setTimeout(
    () => onPhase('held'),
    RETRY_BUILDING_AFTER_MS
  );
  try {
    return await requestHeldDeck(passToken);
  } finally {
    clearTimeout(showChecking);
  }
}

// The held claim goes first because it answers fast when there is no hold,
// while the AI resume is the slow conversion itself; a held claim that fails
// still lets an AI preview buyer resume, and when both fail the visitor hears
// about the held deck, the one the gate promised. Stripe can confirm the
// payment a few seconds after the buyer is back, so a refused pass is retried.
// Each request waits a tick and checks for cancellation first, so a StrictMode
// remount never sends a claim whose result nobody reads.
async function deliverPassDeck(
  passToken: string,
  isCancelled: () => boolean,
  onPhase: (phase: PassDeckPhase) => void
): Promise<PassDeckResult | null> {
  let attempt = 0;
  while (true) {
    await Promise.resolve();
    if (isCancelled()) return null;
    const held =
      attempt === 0
        ? await requestHeldDeck(passToken)
        : await retryHeldDeck(passToken, onPhase);
    const heldStatus = held?.status ?? HELD_REQUEST_FAILED;
    if (heldStatus === 403 && attempt < CHECKOUT_CLAIM_RETRIES) {
      attempt += 1;
      onPhase('confirming');
      await new Promise((resolve) =>
        setTimeout(resolve, CHECKOUT_CLAIM_RETRY_MS)
      );
      continue;
    }
    if (held != null && !triesPreviewAfter(heldStatus)) {
      return { response: held, phase: 'held', status: heldStatus };
    }
    if (isCancelled()) return null;
    onPhase('ai');
    let preview: Response;
    try {
      preview = await get2ankiApi().resumeAiPreview(passToken);
    } catch (error) {
      if (heldRequestFailed(heldStatus)) {
        return { response: null, phase: 'held', status: heldStatus };
      }
      throw error;
    }
    const heldOwnsTheOutcome =
      preview.status === 404 ||
      (heldRequestFailed(heldStatus) && !previewAnswered(preview.status));
    if (heldOwnsTheOutcome) {
      return { response: preview, phase: 'held', status: heldStatus };
    }
    return { response: preview, phase: 'ai', status: preview.status };
  }
}

function deckTitle(name: string | null | undefined): string {
  return (name ?? '').replace(/\.apkg$/i, '').trim();
}

function displayFilename(fileInput: HTMLInputElement | null): string {
  const files = fileInput?.files;
  if (!files || files.length === 0) return '';
  if (files.length === 1) return files[0].name;
  return `${files.length} files`;
}

const THIN_DECK_MAX_CARDS = 3;

function isThinPdfOrTxtDeck(
  cardCount: number | null,
  filename: string
): cardCount is number {
  if (cardCount == null || cardCount <= 0 || cardCount >= THIN_DECK_MAX_CARDS) {
    return false;
  }
  if (/my clippings\.txt$/i.test(filename)) {
    return false;
  }
  return /\.(pdf|txt)$/i.test(filename);
}

// A paying account's thin-deck notice waits for its credits: with none left,
// telling it to turn on Claude cards points at a deck that still builds
// without AI. A read that finished, or waited too long, without a balance
// keeps the usual advice, and so does a plan with no AI allowance, which the
// badge leaves out too.
function thinDeckNoticeReason(
  isPaying: boolean,
  isAuthenticated: boolean,
  { credits, settled }: AiCreditsRead
): ThinDeckReason | null {
  if (!isPaying) return 'fewCardsPaidAi';
  if (!isAuthenticated) return 'fewCards';
  if (credits == null) return settled ? 'fewCards' : null;
  if (credits.allowance === 0) return 'fewCards';
  return credits.credits <= 0 ? 'fewCardsNoCredits' : 'fewCards';
}

// Requests a Claude button sent (the empty state's and the PDF question's
// "Make cards with AI"), so Try again and
// a resumed upload can tell them from an upload that followed the settings.
const CLAUDE_RESENDS = new WeakSet<FormData>();

// Requests the PDF layout switch on a finished deck sent: the visitor picked
// that layout, so the deck it makes offers no switch back.
const PDF_LAYOUT_PICKS = new WeakSet<FormData>();

const OTHER_PDF_LAYOUT = new Map<PdfFallbackMode, PdfFallbackMode>([
  ['pairs', 'single'],
  ['single', 'pairs'],
]);

// A resend names the account that first sent the kept files, so the server
// refuses it under any other session: 'none' for a visitor who was signed
// out. Files whose sender is unknown are never sent back.
const KEPT_OWNER_FIELD = 'kept-owner';
// The company whose name was on the page when the person sent the file. The
// server runs no AI when the account uses another one by then.
const AGREED_AI_PROVIDER_FIELD = 'ai-provider';

function senderField(owner: number | null): string {
  return owner === null ? 'none' : String(owner);
}

// The server names the session every upload ran under, which settles whose
// files these are better than any account read the page makes afterwards.
const UPLOAD_OWNER_HEADER = 'X-Upload-Owner';

function sessionChangedKey(
  sender: number | null | undefined,
  signedInNow: boolean
): string {
  if (!signedInNow) return 'upload.form.signedOutSinceUpload';
  if (sender === null) return 'upload.form.signedInSinceUpload';
  return 'upload.form.otherAccountSinceUpload';
}

function withFilesAgain(source: FormData, files: File[]): FormData {
  const next = new FormData();
  for (const [key, value] of source.entries()) next.append(key, value);
  if (
    !next
      .getAll('pakker')
      .some((entry) => entry instanceof File && entry.name !== '')
  ) {
    next.delete('pakker');
    for (const file of files) next.append('pakker', file, file.name);
  }
  return next;
}

function sessionNamed(value: string | null): number | null | undefined {
  if (value === 'none') return null;
  if (value == null || !/^\d+$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

// How long a paying account's thin-deck notice waits for its credits before
// giving the usual advice, as the page did before it read them.
const CREDITS_WAIT_MS = 2000;

interface KeptFiles {
  files: File[];
  owner: number | null | undefined;
}

const NO_KEPT_FILES: KeptFiles = { files: [], owner: null };

interface AiConsent {
  provider: AiProviderId;
  switchMarker: string | null;
}

const sameAiConsent = (a: AiConsent, b: AiConsent): boolean =>
  a.provider === b.provider && a.switchMarker === b.switchMarker;

interface KeptResend {
  formData: FormData;
  files: File[];
  isRetry: boolean;
}

function StrokeIcon({
  className,
  children,
}: Readonly<{ className?: string; children: ReactNode }>) {
  return (
    <svg
      className={className}
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function UploadCloudIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <path d="M10 13V3.5" />
      <path d="M6 7.5l4-4 4 4" />
      <path d="M3.5 12.5v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.5" />
    </StrokeIcon>
  );
}

function CheckCircleIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M7 10.25l2 2 4-4.5" />
    </StrokeIcon>
  );
}

function FileIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <path d="M11.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7z" />
      <path d="M11.5 2.5V7H16" />
    </StrokeIcon>
  );
}

function CloseIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <path d="M5.5 5.5l9 9" />
      <path d="M14.5 5.5l-9 9" />
    </StrokeIcon>
  );
}

function DownloadIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <path d="M10 3.5V13" />
      <path d="M6 9l4 4 4-4" />
      <path d="M3.5 12.5v2.5a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-2.5" />
    </StrokeIcon>
  );
}

function InfoIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M10 9v4.5" />
      <path d="M10 6.5v.01" />
    </StrokeIcon>
  );
}

function DropboxIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 4l8 5-8 5-8-5 8-5zm16 0l8 5-8 5-8-5 8-5zM0 19l8-5 8 5-8 5-8-5zm24-5l8 5-8 5-8-5 8-5zM8 26l8-5 8 5-8 5-8-5z" />
    </svg>
  );
}

function GoogleDriveIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M11 4h10l10 17.5h-10L11 4zm-1 1.7L0 23.2 5 32h10L5 14.5 10 5.7zM10.5 23.5h21L26.5 32H5.5l5-8.5z" />
    </svg>
  );
}

function WarningIcon({ className }: Readonly<{ className?: string }>) {
  return (
    <StrokeIcon className={className}>
      <path d="M8.8 3.6L2.4 14.6a1.4 1.4 0 0 0 1.2 2.1h12.8a1.4 1.4 0 0 0 1.2-2.1L11.2 3.6a1.4 1.4 0 0 0-2.4 0z" />
      <path d="M10 8v3.5" />
      <path d="M10 14v.01" />
    </StrokeIcon>
  );
}

function UploadForm({
  setErrorMessage,
  aiOn = false,
  sample = false,
  onPassDeckStarted,
  holdChosenFiles,
  deckHeadingLevel = 2,
  idleNotesTarget,
  onConvertingChange,
}: Readonly<UploadFormProps>) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const dropzoneIdPrefix = useId();
  const dropzoneIds = {
    prompt: `${dropzoneIdPrefix}-prompt`,
    or: `${dropzoneIdPrefix}-or`,
    choose: `${dropzoneIdPrefix}-choose`,
    formats: `${dropzoneIdPrefix}-formats`,
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileInputKindRef = useRef<FileInput | null>(null);
  const convertRef = useRef<HTMLButtonElement>(null);
  const downloadRef = useRef<HTMLAnchorElement>(null);
  // The files behind the last local submit, kept so a rescue button can send
  // them back with the chosen rule, and the account that sent them (undefined
  // until the page has account data). The two change together. Remote
  // (Dropbox, Drive) submits clear them: those bytes never reach the browser,
  // so no button is offered for them. A PDF unlocked with its password clears
  // them too: sent back without the password, it fails.
  const [keptFiles, setKeptFiles] = useState<KeptFiles>(NO_KEPT_FILES);
  const [pdfLayoutSwitchOffered, setPdfLayoutSwitchOffered] = useState(false);
  const [wordChoice, setWordChoice] = useState<WordLayoutPrompt | null>(null);
  const [wordChoiceFromDeck, setWordChoiceFromDeck] = useState(false);
  const [wordLayoutMade, setWordLayoutMade] = useState<{
    layout: WordLayoutRule;
    remembered: boolean;
  } | null>(null);
  const [wordLayoutGuessedFrom, setWordLayoutGuessedFrom] =
    useState<WordLayoutPrompt | null>(null);
  const rescueFiles = keptFiles.files;
  const rescueFilesOwner = keptFiles.owner;
  const forgetKeptFiles = () => {
    setKeptFiles(NO_KEPT_FILES);
    setSenderUnknown(false);
  };
  // Moves on whenever the screen starts over, a file is dropped or a new file
  // goes out, so a resend whose account check outlives the screen it was
  // tapped on is dropped.
  const screenEpochRef = useRef(0);
  const [claudeResendHeld, setClaudeResendHeld] = useState<
    'unconfirmed' | 'companyChanged' | null
  >(null);
  // Files whose sender the page never learned are not sent back; the screen
  // says why and offers to choose the file again.
  const [senderUnknown, setSenderUnknown] = useState(false);
  const moveScreenOn = () => {
    screenEpochRef.current += 1;
    setClaudeResendHeld(null);
    setSenderUnknown(false);
  };
  // The resend button whose account check is running: it reads "Checking
  // who's signed in" while every resend button waits.
  const [resendTapped, setResendTapped] = useState<string | null>(null);
  const [oversizedRefusal, setOversizedRefusal] = useState<{
    error: UploadErrorBody;
    fileName: string | null;
  } | null>(null);
  const resendPending = resendTapped != null;
  const lastFormDataRef = useRef<FormData | null>(null);
  const lastSentAiConsentRef = useRef<AiConsent>({
    provider: 'anthropic',
    switchMarker: null,
  });
  const [waitingForDeck, setWaitingForDeck] = useState(false);
  const stopWaitingRef = useRef<(() => void) | null>(null);
  const uploadProgress = useUploadProgress();
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [uploadCancelled, setUploadCancelled] = useState(false);
  useScreenAwake(uploadProgress.view != null);
  const currentUploadProgress = uploadProgress.current;
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      stopWaitingRef.current?.();
    };
  }, []);
  // True while the last submit was the AI resend from the empty state, so a
  // second empty result after Claude tried never offers AI again.
  const [lastSubmitUsedAi, setLastSubmitUsedAi] = useState(false);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout>>(null);
  const [sampleRun, setSampleRun] = useState(false);
  const { validation, validate, reset: resetValidation } = useFileValidation(t);

  const {
    zoneState,
    setZoneState,
    batchResult,
    setBatchResult,
    downloadLink,
    setDownloadLink,
    downloadRecovered,
    setDownloadRecovered,
    deckName,
    setDeckName,
    cardCount,
    setCardCount,
    mcqCount,
    setMcqCount,
    mcqSkippedCount,
    setMcqSkippedCount,
    droppedImageCount,
    overSplit,
    setDroppedImageCount,
    imageDropReason,
    setImageDropReason,
    expiredNotionImageCount,
    setExpiredNotionImageCount,
    coloredTextPageCount,
    setColoredTextPageCount,
    emptyBackCount,
    setEmptyBackCount,
    emptyBackSource,
    setEmptyBackSource,
    blankBackCount,
    setBlankBackCount,
    cardsLeftOut,
    setCardsLeftOut,
    cherrySkippedCount,
    setCherrySkippedCount,
    foldedToggleCount,
    setFoldedToggleCount,
    cardsHeldBack,
    setCardsHeldBack,
    heldForPlan,
    setHeldForPlan,
    deckCardCap,
    setDeckCardCap,
    heldDeck,
    setHeldDeck,
    aiPreviewCards,
    setAiPreviewCards,
    aiPreviewUnavailable,
    setAiPreviewUnavailable,
    claudeEligible,
    setClaudeEligible,
    setOverSplit,
    creditsUsed,
    setCreditsUsed,
    structureRescuedRule,
    setStructureRescuedRule,
    pdfChoice,
    setPdfChoice,
    pdfFallbackMode,
    setPdfFallbackMode,
    mcqDrawerOpen,
    setMcqDrawerOpen,
    mcqShowAnswer,
    setMcqShowAnswer,
    warningMessage,
    setWarningMessage,
    warningCode,
    setWarningCode,
    limitInfo,
    setLimitInfo,
    localError,
    setLocalError,
    setProgressWidth,
    progressSlow,
    setProgressSlow,
    uploadingFiles,
    setUploadingFiles,
    showFallback,
    setShowFallback,
    dropboxFilename,
    setDropboxFilename,
    dropboxPending,
    setDropboxPending,
    dropboxError,
    setDropboxError,
    driveFilename,
    setDriveFilename,
    driveMimeType,
    setDriveMimeType,
    drivePending,
    setDrivePending,
    driveError,
    setDriveError,
    source,
    setSource,
    showInlineChat,
    setShowInlineChat,
    showErrorInlineChat,
    setShowErrorInlineChat,
    lockedPdfInfo,
    setLockedPdfInfo,
    pdfCredential,
    setPdfCredential,
    pdfUnlockError,
    setPdfUnlockError,
    pdfAttemptCount,
    setPdfAttemptCount,
    networkRetryFiles,
    setNetworkRetryFiles,
    unreadableFile,
    setUnreadableFile,
    resetForm,
  } = useUploadFormState(() => {
    resetValidation();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
    }
    setSampleRun(false);
    moveScreenOn();
  });

  const currentFilename = (): string =>
    driveFilename ?? dropboxFilename ?? displayFilename(fileInputRef.current);

  const blankBackSource = (): 'blank' | 'blankSheet' =>
    isSpreadsheetName(currentFilename()) ? 'blankSheet' : 'blank';

  // Choosing to start over gives up on the pending file too, so the next
  // visit does not offer it again.
  const startOver = () => {
    clearPendingUpload();
    setWordChoice(null);
    setWordLayoutMade(null);
    setWordLayoutGuessedFrom(null);
    resetForm();
  };

  const handleSourceChange = (next: UploadSource) => {
    const { clearDrive, clearDropbox } = getStaleSourceState(next);
    if (clearDrive) {
      setDriveFilename(null);
      setDriveMimeType(null);
      setDriveError(null);
    }
    if (clearDropbox) {
      setDropboxFilename(null);
      setDropboxError(null);
    }
    setSource(next);
  };

  const conversionSuccessHandlers: ConversionSuccessHandlers = {
    setWarningMessage,
    setWarningCode,
    setDeckName,
    setCardCount,
    setMcqCount,
    setMcqSkippedCount,
    setDroppedImageCount,
    setImageDropReason,
    setExpiredNotionImageCount,
    setColoredTextPageCount,
    setEmptyBackCount,
    setEmptyBackSource,
    setBlankBackCount,
    setCardsLeftOut,
    setCherrySkippedCount,
    setFoldedToggleCount,
    setCardsHeldBack,
    setDeckCardCap,
    setHeldForPlan,
    setOverSplit,
    setCreditsUsed,
    setDownloadLink,
    setProgressWidth,
    setBatchResult,
    setHeldDeck,
    setAiPreviewCards,
    setAiPreviewUnavailable,
    setClaudeEligible,
    setZoneState: (state) => {
      setDeckKeptForAccount(keptForAccountRef.current);
      keptForAccountRef.current = false;
      setZoneState(state);
    },
    setStructureRescuedRule,
    setPdfFallbackMode,
    recoverDownload: (recoveryUrl, errorMessage) => {
      setDownloadLink(recoveryUrl);
      setDownloadRecovered(true);
      // Same shape as the failure it replaces, so the 30-day baseline of
      // lost downloads stays comparable; `recovered` splits the two.
      track('upload_failed', {
        reason: 'network',
        recovered: true,
        message: errorMessage.slice(0, 200),
        fileSizeBytes: fileInputRef.current?.files?.[0]?.size ?? null,
      });
    },
  };

  const {
    data: userLocals,
    isLoading: userLocalsLoading,
    isError: userLocalsFailed,
    refetch: refetchUserLocals,
  } = useUserLocals();
  const passPrices = usePassPrices();
  const queryClient = useQueryClient();
  const isAuthenticated = userLocals?.user?.id != null;
  const currentOwnerId = userLocals?.user?.id ?? null;
  const aiProviderId = currentAiProviderId(userLocals?.aiProviders);
  const aiConsentOnPage = (): AiConsent => ({
    provider: aiProviderId,
    switchMarker: aiSwitchMarker(),
  });
  const consentStillHolds = (consent: AiConsent) =>
    sameAiConsent(lastSentAiConsentRef.current, consent);
  const dropConsentForPreviousProvider = (
    formData: FormData,
    consent: AiConsent
  ) => {
    if (consentStillHolds(consent)) return;
    applyStoredAiChoice(formData);
    formData.delete(GIFT_SWITCH_FIELD);
  };
  const isPaying = isPayingUser(userLocals?.locals);
  const passFirst = userLocals?.features?.limitWallPassFirst === true;
  const [dayPassPending, setDayPassPending] = useState(false);
  const [anonCopyRecovered, setAnonCopyRecovered] = useState(false);
  const [deckKeptForAccount, setDeckKeptForAccount] = useState(false);
  const keptForAccountRef = useRef(false);
  const recoveryTokenRef = useRef<string | null>(null);
  const recoverySubmittedAtRef = useRef(0);
  const [dayPassError, setDayPassError] = useState<string | null>(null);
  const showSignInPrompt = userLocals != null && !isAuthenticated;
  // Held in the drop zone from first paint for a visitor with no session, so
  // the zone does not grow when locals arrive.
  const showAnonCapHint =
    showSignInPrompt || (userLocalsLoading && !hasSessionHint());
  const cardUsage = useCardUsage(isAuthenticated);
  const cardReset = useCardReset();
  const usageRead = useQuery({
    queryKey: [...CARD_USAGE_QUERY_KEY, userLocals?.user?.id ?? null],
    queryFn: getCardUsage,
    enabled: false,
  });
  const [usageStaleBefore, setUsageStaleBefore] = useState(0);
  const atMonthlyLimit =
    isAuthenticated &&
    userLocals?.user?.patreon !== true &&
    cardUsage != null &&
    !cardUsage.unlimited &&
    !cardUsage.loading &&
    cardUsage.cards_used >= cardUsage.cards_limit;
  // Claude cards bought credits pay for are not counted toward the month, so
  // the wall steps aside in the Claude mode while the server says those
  // credits pay for the next upload. The preemptive paywall_shown event and
  // the zone activity still follow the limit itself, as for a gift holder.
  // Read only at the wall in the Claude mode; the upload page has usually
  // filled the same cache already.
  const boughtCredits = useAiCredits(aiOn && atMonthlyLimit && !isPaying);
  const boughtCreditsLiftWall =
    aiOn && !isPaying && boughtCredits?.boughtCreditsPayUploads === true;
  const isUploadLocked = atMonthlyLimit && !boughtCreditsLiftWall;
  const { openChooser, isConfigured: isDropboxConfigured } =
    useDropboxChooser(ACCEPTED_EXTENSIONS);
  const { openPicker, isConfigured: isGoogleDriveConfigured } =
    useGooglePicker();
  const driveButtonRef = useRef<HTMLButtonElement>(null);
  const claimAttemptedRef = useRef(false);
  const [planClaim, setPlanClaim] = useState(false);
  const [alsoClaimed, setAlsoClaimed] = useState(0);
  // A free sign-up claim cut at the preview or at the cards left this month:
  // what is still held back, and whether the source is saved so a pass
  // releases it without a re-upload.
  const [claimPreview, setClaimPreview] = useState<{
    heldBack: number;
    saved: boolean;
    cutAt: 'preview' | 'month';
    deckCardCap: number | null;
  } | null>(null);
  const [returnedFromCheckout] = useState(() => {
    const params = new URLSearchParams(globalThis.location?.search ?? '');
    return (
      params.get('from') === 'pass' || params.get('checkout') === 'success'
    );
  });
  // Captured at first render, before UploadPage strips pass_session from the
  // URL, so the resume always has the token from THIS return (not a stale one).
  const [passSessionToken] = useState(() => {
    const session = new URLSearchParams(globalThis.location?.search ?? '').get(
      'pass_session'
    );
    return session != null && session.length > 0 ? session : null;
  });
  const [resumingPreview, setResumingPreview] = useState(false);
  const [resumePhase, setResumePhase] = useState<PassDeckPhase>('held');
  const [aiPreviewPending] = useState(aiPreviewCheckoutMarked);
  const [passResumeNotice, setPassResumeNotice] = useState<string | null>(null);
  const [passReturnSettled, setPassReturnSettled] = useState(false);
  const awaitingPassReturn =
    passSessionToken != null && !isAuthenticated && !passReturnSettled;
  const aiPreviewResumeRef = useRef(false);
  const lastAnswerServerMsRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isAuthenticated || claimAttemptedRef.current) return;
    claimAttemptedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        let hold = await get2ankiApi().getHeldDeck();
        // The pass or plan is written by Stripe's webhook, which can land a
        // few seconds after the buyer is back here; until then the deck they
        // paid to unlock is not visible to the claim check.
        for (
          let attempt = 0;
          hold == null &&
          returnedFromCheckout &&
          attempt < CHECKOUT_CLAIM_RETRIES;
          attempt++
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, CHECKOUT_CLAIM_RETRY_MS)
          );
          // A visitor who starts an upload while waiting keeps that upload.
          if (cancelled || zoneStateRef.current !== 'idle') return;
          hold = await get2ankiApi().getHeldDeck();
        }
        if (cancelled || hold == null) return;
        setHeldDeck({
          cardCount: hold.cardCount,
          cardsHeldBack: hold.cardsHeldBack,
          totalCards: hold.cardCount + hold.cardsHeldBack,
        });
        setZoneState('claimingHeld');
        const result = await get2ankiApi().claimHeldDeck();
        if (cancelled) return;
        if (result.status === 200 && result.downloadKey != null) {
          setPlanClaim(result.kind === 'plan');
          setAlsoClaimed(result.alsoClaimed ?? 0);
          const claimHeldBack = result.cardsHeldBack ?? 0;
          const claimSaved = result.heldForPlan === true;
          const claimLeftOut = result.cardsLeftOut ?? 0;
          // Saved for a plan, a pass builds the answerless lines too, so they
          // count in the offer instead of a notice to edit the file.
          const leftOutSaved = claimHeldBack > 0 && claimSaved;
          setClaimPreview(
            claimHeldBack > 0
              ? {
                  heldBack: claimHeldBack + (leftOutSaved ? claimLeftOut : 0),
                  saved: claimSaved,
                  cutAt: result.cutAt === 'month' ? 'month' : 'preview',
                  deckCardCap: result.deckCardCap ?? null,
                }
              : null
          );
          setDownloadLink(recoveryDownloadUrl(result.downloadKey));
          if (result.deckName) setDeckName(result.deckName);
          setCardCount(result.cardCount);
          setCardsLeftOut(leftOutSaved ? 0 : claimLeftOut);
          setProgressWidth(100);
          setZoneState('heldReady');
        } else if (result.status === 404 || result.status === 410) {
          setZoneState('heldExpired');
        } else if (result.status === 409) {
          leaveTo(
            result.monthlyLimit == null
              ? '/limit?kind=card_count'
              : monthlyLimitWallPath(result.monthlyLimit)
          );
        } else if (result.error?.code === 'empty_export') {
          setLocalError(result.error);
          setZoneState('emptyDeck');
        } else if (isUnreadableContentCode(result.error?.code)) {
          setLocalError(result.error);
          setZoneState('error');
        } else {
          resetForm();
          reportClientError(claimFailure(result.status, result.error), {
            surface: 'held_deck_claim',
          });
          setErrorMessage(new UserNotice(t('upload.form.liveError')));
        }
      } catch (error) {
        if (cancelled) return;
        resetForm();
        reportClientError(error, { surface: 'held_deck_claim' });
        setErrorMessage(new UserNotice(t('upload.form.liveError')));
      }
    })();
    return () => {
      cancelled = true;
      claimAttemptedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // A visitor who bought a pass without an account comes back with the pass
  // session in the URL. Release the deck held for them, or resume the AI
  // conversion of the file they previewed, using THIS return's token, so they
  // never upload it again. Waits
  // for user locals so a signed-in visitor (who has no anonymous pass) is not
  // sent down this path. A failed resume shows a clear next step instead of a
  // silent reset.
  useEffect(() => {
    if (aiPreviewResumeRef.current) return;
    if (passSessionToken == null || userLocalsLoading || isAuthenticated) {
      return;
    }
    aiPreviewResumeRef.current = true;
    // Persist the fresh token so a follow-up upload also carries the pass.
    storePassToken(passSessionToken);
    let cancelled = false;
    const progress: { phase: PassDeckPhase } = { phase: 'held' };
    onPassDeckStarted?.();
    void (async () => {
      setResumingPreview(true);
      setPassResumeNotice(null);
      setZoneState('converting');
      setProgressWidth(10);
      try {
        const result = await deliverPassDeck(
          passSessionToken,
          () => cancelled,
          (next) => {
            progress.phase = next;
            setResumePhase(next);
          }
        );
        if (cancelled || result == null) return;
        if (result.response?.status === 200) {
          await applyConversionSuccess(
            result.response,
            conversionSuccessHandlers
          );
          return;
        }
        const code = await passDeckErrorCode(result.response);
        if (cancelled) return;
        setPassResumeNotice(
          result.phase === 'held'
            ? heldClaimNoticeFor(result.status, code, t)
            : resumeNoticeFor(result.status, code, t)
        );
        setZoneState('idle');
        setProgressWidth(10);
      } catch {
        if (cancelled) return;
        setPassResumeNotice(
          progress.phase === 'ai'
            ? t('aiPreview:resumeError')
            : t('anonymousPass:claimError')
        );
        setZoneState('idle');
        setProgressWidth(10);
      } finally {
        if (!cancelled) {
          setResumingPreview(false);
          setPassReturnSettled(true);
          clearAiPreviewCheckout();
        }
      }
    })();
    return () => {
      cancelled = true;
      clearAiPreviewCheckout();
      // Allow a remount (React StrictMode double-invoke) to run the resume
      // again rather than leaving the spinner stuck on the first, cancelled run.
      aiPreviewResumeRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passSessionToken, userLocalsLoading, isAuthenticated]);

  const leavingRef = useRef(false);
  const leaveTo = (url: string): void => {
    leavingRef.current = true;
    globalThis.location.href = url;
  };
  const leaveViaRedirect = (request: Response): boolean => {
    if (request.redirected) {
      leavingRef.current = true;
    }
    return handleRedirect(request);
  };

  const handleDayPass = async () => {
    setDayPassError(null);
    setDayPassPending(true);
    track('paywall_upgrade_clicked', {
      surface: 'upload_limit_wall',
      plan: 'day_pass',
    });
    try {
      const result = await get2ankiApi().startPassCheckout(
        '24h',
        undefined,
        'upload-limit-wall'
      );
      if ('url' in result) {
        leaveTo(result.url);
        return;
      }
      setDayPassError(
        result.status === 'conflict'
          ? purchaseConflictMessage(t, result, i18n.language)
          : t('upload.limit.checkoutError')
      );
    } catch {
      setDayPassError(t('upload.limit.checkoutOffline'));
    } finally {
      setDayPassPending(false);
    }
  };

  const zoneStateRef = useRef(zoneState);
  useEffect(() => {
    zoneStateRef.current = zoneState;
  }, [zoneState]);

  // The AI setting a signed-out submit carries. buildFormData and the folder/
  // Dropbox/Drive/retry paths all copy localStorage, which can hold a stale
  // `claude-ai-flashcards` from an old signed-in session or the AI landing
  // page. Signed-in users and anonymous pass holders keep that stored setting
  // (a pass holder is treated as paying, so flag-off must still give them AI);
  // everyone else gets the explicit toggle intent, so the preview never runs on
  // a page that hides the toggle. Every signed-out submit path calls this after
  // building its form.
  const applyAnonymousAiFlag = (formData: FormData, aiRequested: boolean) => {
    if (isAuthenticated || getStoredPassToken() != null) return;
    formData.set('claude-ai-flashcards', aiRequested ? 'true' : 'false');
  };

  const submitFiles = () => {
    if (zoneStateRef.current === 'converting') return;
    const input = fileInputRef.current;
    if (holdChosenFiles?.(Array.from(input?.files ?? [])) === true) {
      if (input != null) input.value = '';
      return;
    }
    convertRef.current?.click();
  };

  useEffect(() => {
    if (atMonthlyLimit) {
      track('paywall_shown', {
        surface: 'upload_limit_wall',
        variant: 'preemptive',
      });
    }
  }, [atMonthlyLimit]);

  const guardrailVisible =
    validation != null && zoneState === 'idle' && !isUploadLocked;

  const trackedValidationRef = useRef<FileValidationResult | null>(null);
  useEffect(() => {
    if (!guardrailVisible || validation == null) return;
    if (trackedValidationRef.current === validation) return;
    trackedValidationRef.current = validation;
    trackValidationShown(validation);
  }, [guardrailVisible, validation]);

  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState<
    'tooBig' | 'empty' | 'failed' | null
  >(null);

  const handleFolderDrop = async (
    entries: Array<FileSystemEntry | null>,
    droppedFolderName: string
  ) => {
    moveScreenOn();
    setFolderError(null);
    setFolderName(droppedFolderName);
    setSampleRun(false);
    setZoneState('packaging');
    track('folder_upload_packaged');
    try {
      const droppedFiles = await collectDroppedEntries(entries);
      const zipFile = await zipDroppedFiles(droppedFolderName, droppedFiles);
      const transfer = new DataTransfer();
      transfer.items.add(zipFile);
      fileInputRef.current!.files = transfer.files;
      fileInputKindRef.current = 'drag';
      if (await validate(transfer.files)) {
        submitFiles();
      } else {
        setZoneState('idle');
      }
    } catch (error) {
      if (error instanceof FolderTooBigError) {
        setFolderError('tooBig');
      } else if (error instanceof FolderEmptyError) {
        setFolderError('empty');
      } else {
        setFolderError('failed');
      }
      setZoneState('error');
    }
  };

  const { dropHover } = useDrag({
    onDrop: (event) => {
      if (
        isUploadLocked ||
        zoneState === 'packaging' ||
        zoneState === 'heldForSignup' ||
        zoneStateRef.current === 'converting'
      ) {
        event.preventDefault();
        return;
      }
      const { dataTransfer } = event;
      // webkitGetAsEntry must be read synchronously — DataTransferItemList
      // goes inert once the drop handler returns.
      const entries = dataTransfer
        ? Array.from(dataTransfer.items, (item) =>
            typeof item.webkitGetAsEntry === 'function'
              ? item.webkitGetAsEntry()
              : null
          )
        : [];
      if (hasDirectoryEntry(entries)) {
        const firstDirectory = entries.find((e) => e?.isDirectory === true);
        void handleFolderDrop(entries, firstDirectory?.name ?? 'upload');
        event.preventDefault();
        return;
      }
      if (dataTransfer && dataTransfer.files.length > 0) {
        const { files } = dataTransfer;
        moveScreenOn();
        fileInputRef.current!.files = files;
        fileInputKindRef.current = 'drag';
        void validate(files).then((clean) => {
          if (clean) submitFiles();
        });
      }
      event.preventDefault();
    },
  });

  useEffect(() => {
    if (zoneState === 'converting') {
      setFolderError(null);
    }
  }, [zoneState]);

  useEffect(() => {
    onConvertingChange?.(zoneState === 'converting');
  }, [zoneState, onConvertingChange]);

  useEffect(() => {
    if (zoneState === 'success' && downloadLink && !showFallback) {
      clearPendingUpload();
      queryClient.invalidateQueries({ queryKey: CARD_USAGE_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: AI_CREDITS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: AI_GIFT_QUERY_KEY });
      // A recovered download is a server copy behind a visible button: the
      // user just watched one download fail, so it waits for their click.
      if (downloadRecovered) {
        return;
      }
      if (cardCount !== 0) {
        if (sampleRun) {
          track('sample_deck_downloaded');
        } else {
          fireAnalyticsEvent('deck_downloaded');
          track('deck_downloaded');
        }
        downloadRef.current?.click();
      }
      fallbackTimerRef.current = setTimeout(() => {
        setShowFallback(true);
      }, 3000);
    }
    return () => {
      if (fallbackTimerRef.current) {
        clearTimeout(fallbackTimerRef.current);
      }
    };
  }, [zoneState, downloadLink]);

  useEffect(() => {
    if (zoneState !== 'converting') return;
    setUsageStaleBefore(Date.now());
    setProgressWidth(70);
    const timer = setTimeout(() => {
      setProgressSlow(true);
      setProgressWidth(90);
    }, PROGRESS_SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [zoneState]);

  // A resend refused for a changed account has nothing to talk through: the
  // way on is choosing the file again.
  const ownerChanged =
    zoneState === 'error' && localError?.code === 'owner_changed';
  const errorChatOffered =
    zoneState === 'error' &&
    networkRetryFiles == null &&
    unreadableFile == null &&
    !ownerChanged &&
    !senderUnknown;
  useEffect(() => {
    if (errorChatOffered) {
      track('upload_error_chat_shown');
    }
  }, [errorChatOffered]);

  useEffect(() => {
    if (zoneState === 'success' && showErrorInlineChat) {
      track('upload_error_chat_resolved_retry');
    }
  }, [zoneState, showErrorInlineChat]);

  useEffect(() => {
    if (zoneState === 'emptyDeck') {
      track('upload_empty_deck_chat_shown');
    }
  }, [zoneState]);

  // Buttons need exactly one local file to send back: a remote upload holds
  // no bytes here, and a multi-file submit stops at the first empty file, so
  // its offer would describe only that file.
  // Only the default empty-state body carries offers; the card-filter,
  // Google Drive native and .txt bodies return their own advice first, so
  // nothing is offered or counted as offered there (the Markdown case has
  // its own error code). Any Drive native type is excluded, wider than the
  // three the body names, so a type without its own advice fails safe.
  const emptyStateUsesDefaultBody =
    zoneState === 'emptyDeck' &&
    localError?.code === 'empty_export' &&
    localError.empty_reason !== 'all_filtered' &&
    !(driveMimeType?.startsWith('application/vnd.google-apps.') ?? false) &&
    !/\.txt$/i.test(
      driveFilename ?? dropboxFilename ?? displayFilename(fileInputRef.current)
    );
  const proseTextEmpty =
    zoneState === 'emptyDeck' &&
    localError?.code === 'empty_export' &&
    localError.empty_reason === 'no_toggles' &&
    !lastSubmitUsedAi &&
    /\.txt$/i.test(
      driveFilename ?? dropboxFilename ?? displayFilename(fileInputRef.current)
    );
  const emptyStateOffersAi = emptyStateUsesDefaultBody || proseTextEmpty;
  const offeredRescue =
    emptyStateUsesDefaultBody && rescueFiles.length === 1
      ? localError?.rescue
      : null;

  // Kept files go back only under the account that sent them: on a shared
  // computer another account can sign in from another tab while a result is
  // still on screen, and must not receive that file or pay for it. With no
  // kept files there is nothing to send back, and a page with no account
  // data cannot tell that the account changed.
  const keptFilesBelongElsewhere =
    rescueFiles.length > 0 &&
    rescueFilesOwner !== undefined &&
    userLocals != null &&
    rescueFilesOwner !== currentOwnerId;

  // The sender a new upload goes out as: the account the page shows, or
  // unknown when the page has no account data. The server's answer settles
  // it; a later account read never does.
  const pageSender = (): number | null | undefined =>
    userLocals == null ? undefined : currentOwnerId;

  // Only a fresh submit (the file input, a dropped folder, a handed-over file,
  // a saved upload resumed under its own account) sets the kept files and
  // their account. A resend keeps both as they were.
  const keepSubmittedFiles = (
    files: File[],
    sender: number | null | undefined = pageSender()
  ) => {
    moveScreenOn();
    setWordChoice(null);
    setWordLayoutMade(null);
    setWordLayoutGuessedFrom(null);
    setWordChoiceFromDeck(false);
    setKeptFiles({ files, owner: sender });
  };

  const recordSender = (files: File[], response: Response) => {
    const sender = sessionNamed(response.headers?.get(UPLOAD_OWNER_HEADER));
    if (sender === undefined) return;
    setKeptFiles((kept) =>
      kept.files === files ? { ...kept, owner: sender } : kept
    );
    if (sender !== currentOwnerId) void refetchUserLocals();
  };

  const holdForUnknownSender = () => {
    setSenderUnknown(true);
    setZoneState('error');
  };

  // The account as the server sees it now, or the account the page shows when
  // the read fails or does not answer in time (then it is not confirmed).
  const readAccountAgain = async (): Promise<{
    confirmed: boolean;
    accountId: number | null;
    paying: boolean;
    aiProvider: AiProviderId;
  }> => {
    let stopCap = () => {};
    const capped = new Promise<undefined>((resolve) => {
      const timer = globalThis.setTimeout(resolve, ACCOUNT_READ_CAP_MS);
      stopCap = () => globalThis.clearTimeout(timer);
    });
    try {
      const reread = await Promise.race([refetchUserLocals(), capped]);
      if (reread?.status !== 'success') {
        return {
          confirmed: false,
          accountId: currentOwnerId,
          paying: isPaying,
          aiProvider: aiProviderId,
        };
      }
      const signedInWithoutProviders =
        reread.data?.user?.id != null && reread.data.aiProviders === null;
      return {
        confirmed: !signedInWithoutProviders,
        accountId: reread.data?.user?.id ?? null,
        paying: isPayingUser(reread.data?.locals),
        aiProvider: currentAiProviderId(reread.data?.aiProviders),
      };
    } finally {
      stopCap();
    }
  };

  // The buttons that convert the kept files again go through here. Files whose
  // sender is unknown are never sent back. Otherwise it reads the account
  // again first, since a window that never lost focus still shows the old
  // one, and sends nothing under any account other than the one that sent
  // the files. Without a confirmed account, a Claude resend, which spends
  // credits, holds and says so; any other resend goes out under the browser's
  // session. Each names the account that sent the files, and the server
  // refuses it under any other session. A resend whose screen moved on during
  // the read is dropped.
  const resendPendingRef = useRef(false);
  const resendKeptFiles = async (
    tapped: string,
    prepare: (
      consent: AiConsent
    ) => KeptResend | null | Promise<KeptResend | null>,
    whenUnclear: 'holdForNewCompany' | 'hold' | 'send'
  ) => {
    if (resendPendingRef.current) return;
    if (rescueFilesOwner === undefined) {
      holdForUnknownSender();
      return;
    }
    resendPendingRef.current = true;
    const tappedOn = screenEpochRef.current;
    const consentAtTap = aiConsentOnPage();
    setResendTapped(tapped);
    setClaudeResendHeld(null);
    try {
      if (aiProviderSaving()) await aiProviderSaveSettled();
      const account = await readAccountAgain();
      if (unmountedRef.current || tappedOn !== screenEpochRef.current) return;
      // A page with no account data has nothing to compare an unconfirmed
      // read with; the server still refuses the resend under another session.
      const comparable = account.confirmed || userLocals != null;
      if (comparable && account.accountId !== rescueFilesOwner) return;
      if (!account.confirmed && whenUnclear !== 'send') {
        setClaudeResendHeld('unconfirmed');
        return;
      }
      const consent: AiConsent = {
        provider: account.aiProvider,
        switchMarker: aiSwitchMarker(),
      };
      if (
        whenUnclear === 'holdForNewCompany' &&
        !sameAiConsent(consentAtTap, consent)
      ) {
        setClaudeResendHeld('companyChanged');
        return;
      }
      const resend = await prepare(consent);
      if (resend == null) return;
      resend.formData.set(KEPT_OWNER_FIELD, senderField(rescueFilesOwner));
      void runFileUpload(
        resend.formData,
        resend.files,
        resend.isRetry,
        resend.isRetry ? 'retry' : 'resend',
        consent,
        consentAtTap.provider
      );
    } finally {
      resendPendingRef.current = false;
      if (!unmountedRef.current) setResendTapped(null);
    }
  };

  const resendLabel = (tapped: string, label: string): string =>
    resendTapped === tapped ? t('upload.form.checkingSignIn') : label;

  // Anonymous and free accounts are sent to the paid plan rather than to a
  // free AI run; a paying account with AI off spends its own credits on a
  // click; one with AI on already had Claude try, so nothing is offered.
  const aiRescuePayingSlot =
    emptyStateOffersAi &&
    isAuthenticated &&
    isPaying &&
    !(aiOn || lastSubmitUsedAi) &&
    rescueFiles.length === 1;
  // On the empty screen the line saying the session changed takes the place
  // of the offers that send the kept file again: ones the screen showed
  // before the change, or ones the session now on the page would get.
  const emptyResendSlot =
    (offeredRescue?.length ?? 0) > 0 || aiRescuePayingSlot;
  const emptyOfferOnScreen = emptyResendSlot && !keptFilesBelongElsewhere;
  const [emptyOfferShown, setEmptyOfferShown] = useState(false);
  useEffect(() => {
    if (zoneState !== 'emptyDeck') {
      setEmptyOfferShown(false);
    } else if (emptyOfferOnScreen) {
      setEmptyOfferShown(true);
    }
  }, [zoneState, emptyOfferOnScreen]);
  const emptySignInChanged =
    keptFilesBelongElsewhere &&
    emptyStateOffersAi &&
    (emptyOfferShown || emptyResendSlot);
  const aiRescueState = (() => {
    if (!emptyStateOffersAi || emptySignInChanged) {
      return null;
    }
    if (!isAuthenticated) return 'anon';
    if (!isPaying) return 'free';
    return aiRescuePayingSlot && !keptFilesBelongElsewhere ? 'paying' : null;
  })();
  useEffect(() => {
    if (aiRescueState != null) {
      track('upload_ai_rescue_shown', { state: aiRescueState });
    }
  }, [aiRescueState]);

  const handleAiRescue = (tapped: 'aiRescue' | 'pdfAi') => {
    if (rescueFiles.length !== 1) return;
    rerunWithAi(rescueFiles, tapped, () =>
      track('upload_ai_rescue_clicked', { state: 'paying' })
    );
  };

  const rerunWithAi = (
    files: File[],
    tapped: string,
    recordSend?: () => void
  ) => {
    void resendKeptFiles(
      tapped,
      () => {
        recordSend?.();
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        formData.set('claude-ai-flashcards', 'true');
        // The gift's own offer is the person's explicit ask, so it may make
        // the account's first grant, as the upload card's switch does.
        if (tapped === 'giftRedo') formData.set(GIFT_SWITCH_FIELD, 'true');
        // The click asks for Claude: two pages make one card, saved on the
        // account or in this browser, would otherwise skip it for a PDF.
        formData.set('pdf-page-pairs', 'false');
        CLAUDE_RESENDS.add(formData);
        setLocalError(null);
        setZoneState('converting');
        setProgressWidth(10);
        setShowFallback(false);
        return { formData, files, isRetry: false };
      },
      'holdForNewCompany'
    );
  };

  const giftCanPay = isAuthenticated && !isPaying;
  const gift = useAiGiftFromHeader(isAuthenticated);
  const giftUsable = giftCanPay && giftOfferOf(gift)?.usableNow === true;
  const giftRedoSlot =
    zoneState === 'success' &&
    giftCanPay &&
    !aiOn &&
    !lastSubmitUsedAi &&
    !sampleRun &&
    !downloadRecovered &&
    cardsHeldBack === 0 &&
    rescueFiles.length > 0 &&
    claudeEligible &&
    giftUsable;
  const giftRedoOffered = giftRedoSlot && !keptFilesBelongElsewhere;
  const giftRedoDeck = giftRedoOffered ? (downloadLink ?? deckName) : null;
  useEffect(() => {
    if (giftRedoDeck != null) track('ai_gift_redo_shown');
  }, [giftRedoDeck]);

  const thinNoticeDeck =
    zoneState === 'success' &&
    !aiOn &&
    cardsHeldBack === 0 &&
    isThinPdfOrTxtDeck(cardCount, currentFilename());
  const creditsRead = useAiCreditsRead(
    thinNoticeDeck && isAuthenticated && isPaying
  );
  // A credits read that hangs must not hide the notice for good.
  const waitingForCredits =
    thinNoticeDeck && isAuthenticated && isPaying && !creditsRead.settled;
  const [creditsWaitEndedFor, setCreditsWaitEndedFor] = useState<string | null>(
    null
  );
  useEffect(() => {
    if (!waitingForCredits || downloadLink == null) return;
    const deck = downloadLink;
    const timer = setTimeout(
      () => setCreditsWaitEndedFor(deck),
      CREDITS_WAIT_MS
    );
    return () => clearTimeout(timer);
  }, [waitingForCredits, downloadLink]);
  // Once the wait gave this deck the usual advice, a late answer does not
  // rewrite the notice under the person reading it.
  const creditsWaitEnded =
    downloadLink != null && creditsWaitEndedFor === downloadLink;
  const thinNoticeReason: ThinDeckReason | null = giftRedoOffered
    ? 'fewCardsGift'
    : thinDeckNoticeReason(
        isPaying,
        isAuthenticated,
        creditsWaitEnded ? { credits: null, settled: true } : creditsRead
      );

  // The line saying the session changed takes the place of an offer: one this
  // deck showed before the change, or one the session now on the page would
  // get. A deck that never had an offer gets no line.
  const [successOfferShown, setSuccessOfferShown] = useState(false);
  useEffect(() => {
    if (zoneState !== 'success') {
      setSuccessOfferShown(false);
    } else if (giftRedoOffered) {
      setSuccessOfferShown(true);
    }
  }, [zoneState, giftRedoOffered]);
  const successSignInChanged =
    keptFilesBelongElsewhere && (successOfferShown || giftRedoSlot);

  const networkErrorOnScreen =
    zoneState === 'error' &&
    !senderUnknown &&
    folderError == null &&
    unreadableFile == null &&
    networkRetryFiles != null;

  // Whether the screen on show puts the line saying the session changed in
  // place of its offers. Each screen draws the line from this, and the page's
  // one live region announces it from this, so the two cannot drift apart.
  const switchLineReplacesOffers = (): boolean => {
    if (ownerChanged) return true;
    switch (zoneState) {
      case 'success':
        return successSignInChanged;
      case 'emptyDeck':
        return emptySignInChanged;
      case 'choosePdfMode':
      case 'chooseWordLayout':
        return keptFilesBelongElsewhere;
      case 'aiPreviewGate':
        return keptFilesBelongElsewhere && aiPreviewCards != null;
      case 'error':
        return keptFilesBelongElsewhere && networkErrorOnScreen;
      default:
        return false;
    }
  };
  const switchLineShown = switchLineReplacesOffers();

  useEffect(() => {
    if (offeredRescue != null && offeredRescue.length > 0) {
      track('upload_rescue_offered', {
        rules: offeredRescue.map((candidate) => candidate.rule),
      });
    }
  }, [offeredRescue]);

  useEffect(() => {
    if (zoneState === 'imageOnly') {
      track('image_only_photo_deck_shown');
    }
  }, [zoneState]);

  // The cancel is announced on the empty zone it returns to, and only there:
  // any screen after it ends the announcement.
  useEffect(() => {
    if (zoneState !== 'idle') setUploadCancelled(false);
  }, [zoneState]);

  const uploadCancelledFiredRef = useRef(false);
  useEffect(() => {
    if (zoneState !== 'converting' || sampleRun) return;
    leavingRef.current = false;
    const fireUploadCancelled = () => {
      if (leavingRef.current) return;
      if (uploadCancelledFiredRef.current) return;
      uploadCancelledFiredRef.current = true;
      const sending = currentUploadProgress();
      track(
        'upload_cancelled',
        sending == null
          ? { stage: 'converting' }
          : { stage: 'uploading', percent_sent: sending.percent }
      );
    };
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      if (leavingRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    globalThis.addEventListener('pagehide', fireUploadCancelled);
    globalThis.addEventListener('beforeunload', warnBeforeLeaving);
    return () => {
      globalThis.removeEventListener('pagehide', fireUploadCancelled);
      globalThis.removeEventListener('beforeunload', warnBeforeLeaving);
    };
  }, [zoneState, sampleRun, currentUploadProgress]);

  // Dropbox and Google Drive post the same multipart shape to their own
  // endpoints and handle the reply identically; only the picker's field name
  // for a file's size differs.
  const readAccountAfterRefusal = (code: UploadErrorBody['code']) => {
    if (code === 'owner_changed' || code === 'ai_provider_changed') {
      void refetchUserLocals();
    }
  };

  const applyRemoteUploadResponse = async (
    request: Response,
    picked: {
      filename: string | null;
      sizeBytes: number | null;
      soleFileName: string | null;
    }
  ): Promise<void> => {
    if (request.redirected) {
      const redirectUrl = new URL(request.url, globalThis.location.origin);
      if (isLimitRedirect(redirectUrl)) {
        if (isAnonymousLimit(redirectUrl)) {
          leaveTo(anonymousLimitPath(redirectUrl, passFirst));
          return;
        }
        const kind = getLimitKind(redirectUrl);
        setLimitInfo({
          filename: picked.filename,
          oversizedFileName: picked.soleFileName,
          fileSizeBytes: kind === 'file_size' ? picked.sizeBytes : null,
          kind,
          monthlyLimit: monthlyLimitOnRedirect(redirectUrl, kind),
        });
        setZoneState('limitReached');
        return;
      }
      leaveViaRedirect(request);
      return;
    }
    if (request.status === 202) {
      leaveTo('/downloads?started=1');
      return;
    }
    if (request.status !== 200) {
      const message = await extractErrorMessage(request);
      setOversizedRefusal(
        request.status === 413
          ? { error: message, fileName: picked.soleFileName }
          : null
      );
      setLocalError(message);
      setZoneState(zoneStateForUploadError(message));
      readAccountAfterRefusal(message.code);
      return;
    }
    await applyConversionSuccess(request, conversionSuccessHandlers);
  };

  const handleDropboxFiles = async (files: DropboxFile[]) => {
    const first = files[0];
    forgetKeptFiles();
    setNetworkRetryFiles(null);
    setLockedPdfInfo(null);
    setDropboxFilename(first?.name ?? null);
    setDropboxError(null);
    setSampleRun(false);
    setZoneState('converting');
    fireAnalyticsEvent('upload_started');
    setProgressWidth(10);
    setShowFallback(false);
    try {
      if (aiProviderSaving()) await aiProviderSaveSettled();
      const formData = new FormData();
      formData.append('files', JSON.stringify(files));
      appendSavedCardSettings(formData);
      applyAnonymousAiFlag(formData, aiOn);
      formData.set(AGREED_AI_PROVIDER_FIELD, aiProviderId);
      const remotePassToken = getStoredPassToken();
      const request = await globalThis.fetch('/api/upload/dropbox', {
        method: 'post',
        body: formData,
        headers:
          remotePassToken == null ? {} : { 'X-Pass-Token': remotePassToken },
      });
      await applyRemoteUploadResponse(request, {
        filename: first?.name ?? null,
        sizeBytes: first?.bytes ?? null,
        soleFileName: files.length === 1 ? first.name : null,
      });
    } catch (error) {
      setLocalError(toFriendlyThrownError(error));
      setZoneState('error');
    }
  };

  const handleDropboxClick = async () => {
    setDropboxError(null);
    setDropboxPending(true);
    try {
      const outcome = await openChooser();
      if (outcome.kind === 'cancelled') return;
      if (outcome.files.length === 0) return;
      await handleDropboxFiles(outcome.files);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Couldn't open Dropbox. Try again in a moment.";
      setDropboxError(message);
    } finally {
      setDropboxPending(false);
    }
  };

  const handleGoogleDriveFiles = async (
    files: GoogleDriveFile[],
    accessToken: string
  ) => {
    const first = files[0];
    forgetKeptFiles();
    setNetworkRetryFiles(null);
    setLockedPdfInfo(null);
    setDriveFilename(first?.name ?? null);
    setDriveMimeType(first?.mimeType ?? null);
    setDriveError(null);
    setSampleRun(false);
    setZoneState('converting');
    fireAnalyticsEvent('upload_started');
    setProgressWidth(10);
    setShowFallback(false);
    try {
      if (aiProviderSaving()) await aiProviderSaveSettled();
      const formData = new FormData();
      formData.append('files', JSON.stringify(files));
      formData.append('googleDriveAuth', accessToken);
      appendSavedCardSettings(formData);
      applyAnonymousAiFlag(formData, aiOn);
      formData.set(AGREED_AI_PROVIDER_FIELD, aiProviderId);
      const remotePassToken = getStoredPassToken();
      const request = await globalThis.fetch('/api/upload/google_drive', {
        method: 'post',
        body: formData,
        headers:
          remotePassToken == null ? {} : { 'X-Pass-Token': remotePassToken },
      });
      await applyRemoteUploadResponse(request, {
        filename: first?.name ?? null,
        sizeBytes: first?.sizeBytes ?? null,
        soleFileName: files.length === 1 ? first.name : null,
      });
    } catch (error) {
      setLocalError(toFriendlyThrownError(error));
      setZoneState('error');
    }
  };

  const handleGoogleDriveClick = async () => {
    setDriveError(null);
    setDrivePending(true);
    // The Google sign-in pop-up takes over the window; anchor the page at
    // the top first so returning from it (or the picker itself) doesn't
    // leave the user scrolled to wherever the browser's default focus
    // restoration happens to land.
    globalThis.scrollTo?.({ top: 0, behavior: 'auto' });
    try {
      const outcome = await openPicker();
      if (outcome.kind === 'cancelled') return;
      if (outcome.files.length === 0) return;
      await handleGoogleDriveFiles(outcome.files, outcome.accessToken);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Couldn't reach Google Drive. Sign in again and retry.";
      setDriveError(message);
    } finally {
      setDrivePending(false);
    }
  };

  const wasDrivePendingRef = useRef(false);
  useEffect(() => {
    // Runs after the DOM commit, once the button is re-enabled — focusing
    // it any earlier (e.g. right after setDrivePending(false)) would be a
    // no-op, since a disabled element can't take focus. preventScroll:
    // handleGoogleDriveClick already anchored the page at the top, so a
    // plain focus() here would just scroll it into view a second time.
    if (wasDrivePendingRef.current && !drivePending) {
      driveButtonRef.current?.focus({ preventScroll: true });
    }
    wasDrivePendingRef.current = drivePending;
  }, [drivePending]);

  const handleUploadLimitRedirect = (
    redirectUrl: URL,
    uploadedFiles: File[]
  ): boolean => {
    if (isAnonymousLimit(redirectUrl)) {
      leaveTo(anonymousLimitPath(redirectUrl, passFirst));
      return true;
    }
    const firstFile = uploadedFiles[0];
    const kind = getLimitKind(redirectUrl);
    setLimitInfo({
      filename: firstFile?.name ?? null,
      oversizedFileName: largestFileName(uploadedFiles),
      fileSizeBytes: kind === 'file_size' ? (firstFile?.size ?? null) : null,
      kind,
      monthlyLimit: monthlyLimitOnRedirect(redirectUrl, kind),
    });
    setZoneState('limitReached');
    return true;
  };

  const handleUploadRedirect = (
    request: Response,
    uploadedFiles: File[]
  ): boolean => {
    const redirectUrl = new URL(request.url, globalThis.location.origin);
    if (isLimitRedirect(redirectUrl)) {
      return handleUploadLimitRedirect(redirectUrl, uploadedFiles);
    }
    return leaveViaRedirect(request);
  };

  const showLockedPdfState = (firstFile: File): void => {
    setLockedPdfInfo({ filename: firstFile.name, file: firstFile });
    setPdfCredential('');
    setPdfUnlockError(null);
    setPdfAttemptCount(0);
    setZoneState('lockedPdf');
  };

  const wordLayoutGuessForVisitor = (
    prompt: WordLayoutPrompt,
    response: Response
  ): WordLayoutRule | null => {
    const sender = sessionNamed(response.headers?.get(UPLOAD_OWNER_HEADER));
    if (sender !== null || !pageSeesVisitorWithoutAccount()) {
      return null;
    }
    return preselectedWordLayout(prompt);
  };

  const makeWordDeckWithGuess = (
    prompt: WordLayoutPrompt,
    layout: WordLayoutRule,
    next: FormData,
    files: File[]
  ): Promise<boolean> => {
    next.delete(ASK_WORD_LAYOUT_FIELD);
    next.set(WORD_LAYOUT_PICK_FIELD, layout);
    next.set(KEPT_OWNER_FIELD, senderField(null));
    track('word_layout_auto_picked', { layout });
    setWordLayoutGuessedFrom(prompt);
    setWordLayoutMade({ layout, remembered: false });
    return runFileUpload(next, files, false, 'resend');
  };

  const handleUploadFailureResponse = async (
    request: Response,
    uploadedFiles: File[]
  ): Promise<boolean> => {
    const cloned = request.clone();
    try {
      const body = await cloned.json();
      const firstFile = uploadedFiles[0];
      if (body?.error === 'needs_password' && firstFile) {
        const lockedPdf = findLockedPdf(uploadedFiles, body.filename);
        if (lockedPdf == null) {
          setLocalError({
            code: 'password_protected_pdf',
            message: 'This PDF is password-protected.',
          });
          setZoneState('error');
          return false;
        }
        showLockedPdfState(lockedPdf);
        return false;
      }
      const wordPrompt = readWordLayoutPrompt(body);
      if (wordPrompt != null) {
        const guess = wordLayoutGuessForVisitor(wordPrompt, request);
        const source = lastFormDataRef.current;
        if (guess != null && source != null) {
          return makeWordDeckWithGuess(
            wordPrompt,
            guess,
            withFilesAgain(source, uploadedFiles),
            uploadedFiles
          );
        }
        setWordChoiceFromDeck(false);
        setWordChoice(wordPrompt);
        setZoneState('chooseWordLayout');
        return false;
      }
      const prompt = readPdfChoicePrompt(body);
      if (prompt != null) {
        setPdfChoice(prompt);
        setZoneState('choosePdfMode');
        track('pdf_fallback_choice_shown', {
          reason: prompt.reason,
          pageBucket: toPageBucket(prompt.pageCount),
        });
        return false;
      }
    } catch {
      // non-JSON response — fall through to error
    }
    const message = await extractErrorMessage(request);
    setOversizedRefusal(
      request.status === 413
        ? { error: message, fileName: largestFileName(uploadedFiles) }
        : null
    );
    setLocalError(message);
    setZoneState(zoneStateForUploadError(message));
    readAccountAfterRefusal(message.code);
    return false;
  };

  const handleUploadError = (
    error: unknown,
    uploadedFiles: File[],
    isRetry: boolean,
    submittedAt: number
  ): false => {
    const isNetworkError = isNetworkThrownError(error);
    const failedFile = uploadedFiles[0];
    const failedFileName = failedFile?.name ?? '';
    const extensionStart = failedFileName.lastIndexOf('.');
    const fileExt =
      extensionStart >= 0
        ? failedFileName.slice(extensionStart).toLowerCase()
        : null;
    const fileSizeBytes = failedFile?.size ?? null;
    if (error instanceof UnreadableFileError) {
      clearPendingUpload();
      track('upload_file_unreadable', {
        reason: error.reason,
        fileSizeBytes,
        fileExt,
        ...(isRetry ? { retry: true } : {}),
      });
      setUnreadableFile(error.file);
      setNetworkRetryFiles(null);
      setLocalError(null);
      setZoneState('error');
      return false;
    }
    track('upload_failed', {
      reason: isNetworkError ? 'network' : 'other',
      message: (error instanceof Error ? error.message : String(error)).slice(
        0,
        200
      ),
      fileSizeBytes,
      fileExt,
      elapsedSeconds: Math.round((Date.now() - submittedAt) / 1000),
      ...(isRetry ? { retry: true } : {}),
    });
    if (isNetworkError && uploadedFiles.length > 0) {
      setNetworkRetryFiles(uploadedFiles);
      setLocalError(null);
    } else {
      setNetworkRetryFiles(null);
      setLocalError(toFriendlyThrownError(error));
    }
    setZoneState('error');
    return false;
  };

  const showMyDecksCopy = (recovered: UserUpload) => {
    clearPendingUpload();
    setDeckName(recovered.filename);
    setCardCount(null);
    setDownloadLink(`/api/download/u/${encodeURIComponent(recovered.key)}`);
    setDownloadRecovered(true);
    setProgressWidth(100);
    setZoneState('success');
    queryClient.invalidateQueries({ queryKey: CARD_USAGE_QUERY_KEY });
  };

  const recoverSignedInDeck = async (
    error: unknown,
    uploadedFiles: File[],
    submittedAt: number
  ): Promise<boolean> => {
    if (!isNetworkThrownError(error)) return false;
    if (!isAuthenticated) return false;
    const target = uploadedFiles[0];
    if (target == null) return false;

    let uploads: UserUpload[];
    try {
      uploads = await get2ankiApi().getUploads();
    } catch {
      return false;
    }
    const recovered = findRecoveredUpload(uploads, target.name, submittedAt);
    if (recovered == null) return false;

    showMyDecksCopy(recovered);
    track('upload_failed', {
      reason: 'network',
      recovered: true,
      source: 'my_decks',
      fileSizeBytes: target.size ?? null,
      elapsedSeconds: Math.round((Date.now() - submittedAt) / 1000),
    });
    return true;
  };

  const fetchAnonymousCopy = async (
    target: { name: string; size: number },
    recoveryToken: string,
    trigger: 'error' | 'retry' | 'reload' | 'wait',
    stillWanted: () => boolean = () => true
  ): Promise<boolean> => {
    let deck: Blob | null;
    try {
      deck = await get2ankiApi().getAnonymousRecoveredDeck(recoveryToken);
    } catch {
      return false;
    }
    if (deck == null || !stillWanted()) return false;

    clearPendingUpload();
    setPassResumeNotice(null);
    setDeckName(target.name.replace(/\.[^.]+$/, ''));
    setCardCount(null);
    setDownloadLink(globalThis.URL.createObjectURL(deck));
    setDownloadRecovered(true);
    setAnonCopyRecovered(true);
    setNetworkRetryFiles(null);
    setLocalError(null);
    setProgressWidth(100);
    setZoneState('success');
    track('upload_failed', {
      reason: 'network',
      recovered: true,
      source: 'anon_recovery',
      trigger,
      fileSizeBytes: target.size ?? null,
      elapsedSeconds: Math.round(
        (Date.now() - recoverySubmittedAtRef.current) / 1000
      ),
    });
    return true;
  };

  const recoverAnonymousDeck = async (
    error: unknown,
    uploadedFiles: File[],
    recoveryToken: string | null,
    trigger: 'error' | 'wait' = 'error'
  ): Promise<boolean> => {
    if (!isNetworkThrownError(error)) return false;
    if (isAuthenticated || recoveryToken == null) return false;
    const target = uploadedFiles[0];
    if (target == null) return false;
    return fetchAnonymousCopy(target, recoveryToken, trigger);
  };

  // The server finishes a conversion after the connection drops, so the deck
  // may only appear minutes later. Keep looking for it, with the status shown,
  // until it turns up, the wait runs out, or the person stops waiting.
  const waitForDroppedDeck = async (
    error: unknown,
    uploadedFiles: File[],
    submittedAt: number,
    recoveryToken: string | null
  ): Promise<boolean> => {
    if (!isNetworkThrownError(error)) return false;
    const canLook = isAuthenticated || recoveryToken != null;
    if (!canLook) return false;

    const lookOnce = async (trigger: 'error' | 'wait') =>
      (await recoverSignedInDeck(error, uploadedFiles, submittedAt)) ||
      (await recoverAnonymousDeck(
        error,
        uploadedFiles,
        recoveryToken,
        trigger
      ));
    if (await lookOnce('error')) return true;

    const delays = dropWaitDelays(Date.now() - submittedAt);
    if (delays.length === 0) return false;

    let stopped = false;
    let wake: (() => void) | null = null;
    stopWaitingRef.current = () => {
      stopped = true;
      wake?.();
    };
    setWaitingForDeck(true);
    setProgressSlow(true);
    try {
      for (const delay of delays) {
        await new Promise<void>((resolve) => {
          const timer = globalThis.setTimeout(resolve, delay);
          wake = () => {
            globalThis.clearTimeout(timer);
            resolve();
          };
        });
        if (stopped || zoneStateRef.current !== 'converting') return false;
        if (await lookOnce('wait')) return true;
        if (stopped) return false;
      }
      return false;
    } finally {
      stopWaitingRef.current = null;
      setWaitingForDeck(false);
    }
  };

  // A retry of the same files keeps the token: the server finishes a
  // conversion after the connection drops, so the first attempt's copy may
  // be waiting by the time the user taps Try again.
  const resolveRecoveryToken = (isRetry: boolean): string | null => {
    if (isAuthenticated) return null;
    if (isRetry && recoveryTokenRef.current != null) {
      return recoveryTokenRef.current;
    }
    recoveryTokenRef.current = globalThis.crypto?.randomUUID?.() ?? null;
    recoverySubmittedAtRef.current = Date.now();
    return recoveryTokenRef.current;
  };

  const pageSeesVisitorWithoutAccount = (): boolean =>
    userLocals != null &&
    !userLocalsFailed &&
    !isAuthenticated &&
    getStoredPassToken() == null;

  const pageSeesFreeAccount = (): boolean =>
    userLocals != null &&
    !userLocalsFailed &&
    !isPaying &&
    getStoredPassToken() == null;

  const freshReadSaysFree = async (): Promise<boolean> => {
    const account = await readAccountAgain();
    return (
      account.confirmed &&
      !account.paying &&
      getStoredPassToken() == null &&
      !returnedFromCheckout
    );
  };

  const refuseOversizedUpload = async (
    uploadedFiles: File[]
  ): Promise<boolean> => {
    const overPaid = findOversizedFile(
      uploadedFiles,
      UPLOAD_FILE_PAYING_MAX_BYTES
    );
    if (overPaid != null) {
      setNetworkRetryFiles(null);
      setOversizedRefusal({ error: FILE_TOO_LARGE, fileName: overPaid.name });
      setLocalError(FILE_TOO_LARGE);
      setZoneState('error');
      return true;
    }
    const overFree = findOversizedFile(
      uploadedFiles,
      UPLOAD_FILE_FREE_MAX_BYTES
    );
    if (overFree == null || !pageSeesFreeAccount()) return false;
    const checkedOn = screenEpochRef.current;
    setZoneState('converting');
    setProgressWidth(10);
    const stillFree = await freshReadSaysFree();
    if (unmountedRef.current) return true;
    if (checkedOn !== screenEpochRef.current) return true;
    if (!stillFree) return false;
    setLimitInfo({
      filename: overFree.name,
      oversizedFileName: overFree.name,
      fileSizeBytes: overFree.size,
      kind: 'file_size',
      monthlyLimit: null,
    });
    setZoneState('limitReached');
    return true;
  };

  const consentForSend = (
    formData: FormData,
    consentWhenMade: AiConsent
  ): AiConsent => {
    const switchMarker = aiSwitchMarker();
    if (switchMarker === consentWhenMade.switchMarker) return consentWhenMade;
    applyStoredAiChoice(formData);
    formData.delete(GIFT_SWITCH_FIELD);
    CLAUDE_RESENDS.delete(formData);
    return {
      provider: aiSessionProvider() ?? consentWhenMade.provider,
      switchMarker,
    };
  };

  const runFileUpload = async (
    formData: FormData,
    uploadedFiles: File[],
    isRetry: boolean,
    trigger: UploadTrigger,
    consentWhenMade: AiConsent = aiConsentOnPage(),
    agreedProvider: string = consentWhenMade.provider
  ): Promise<boolean> => {
    setUploadingFiles(uploadedFiles);
    if (aiProviderSaving()) {
      setZoneState('converting');
      setProgressWidth(10);
      await aiProviderSaveSettled();
      if (unmountedRef.current) return false;
    }
    if (await refuseOversizedUpload(uploadedFiles)) return false;
    const consent = consentForSend(formData, consentWhenMade);
    formData.set(AGREED_AI_PROVIDER_FIELD, agreedProvider);
    // A PDF with no readable text makes no guess for an account: it asks
    // which cards to make, unless this device already said. A visitor
    // without an account gets the deck first and the other layout after.
    const visitorWithoutAccount = pageSeesVisitorWithoutAccount();
    if (
      !formData.has(PDF_FALLBACK_OPTION) &&
      mayNeedPdfQuestion(uploadedFiles)
    ) {
      formData.set(
        PDF_FALLBACK_OPTION,
        visitorWithoutAccount ? visitorPdfFallback() : 'ask'
      );
    }
    setPdfLayoutSwitchOffered(
      visitorWithoutAccount && !PDF_LAYOUT_PICKS.has(formData)
    );
    if (asksWordLayout(formData, uploadedFiles)) {
      formData.set(ASK_WORD_LAYOUT_FIELD, 'true');
    }
    lastFormDataRef.current = formData;
    lastSentAiConsentRef.current = consent;
    // The server has no HEIC reader, so an iPhone photo would come back as an
    // empty deck; Photo to Deck reads it in the browser instead.
    if (uploadedFiles.length > 0 && uploadedFiles.every(isHeicPhoto)) {
      clearPendingUpload();
      setZoneState('imageOnly');
      return true;
    }
    setLastSubmitUsedAi(formData.get('claude-ai-flashcards') === 'true');
    const submittedAt = Date.now();
    const recoveryToken = resolveRecoveryToken(isRetry);
    let keptThisRun = false;
    keptForAccountRef.current = false;
    setAnonCopyRecovered(false);
    setDeckKeptForAccount(false);
    setSampleRun(false);
    dismissLastDeckGoneAtSignIn();
    setZoneState('converting');
    saveFilenameForReattach(uploadedFiles[0]?.name ?? null);
    const aiFlagSent = formData.get('claude-ai-flashcards');
    const namedSender = formData.get(KEPT_OWNER_FIELD);
    const isResend = typeof namedSender === 'string';
    savePendingUpload(
      uploadedFiles,
      submittedAt,
      recoveryToken,
      typeof aiFlagSent === 'string' ? aiFlagSent : null,
      CLAUDE_RESENDS.has(formData),
      isResend ? sessionNamed(namedSender) : pageSender(),
      { ...consent, provider: agreedProvider }
    );
    setNetworkRetryFiles(null);
    setUnreadableFile(null);
    fireAnalyticsEvent('upload_started');
    track('upload_submitted', uploadSubmittedProps(uploadedFiles, trigger));
    setProgressWidth(10);
    setShowFallback(false);
    try {
      const body = await snapshotUploadBody(formData, uploadedFiles);
      const passToken = getStoredPassToken();
      const uploadHeaders: Record<string, string> =
        passToken == null ? {} : { 'X-Pass-Token': passToken };
      if (recoveryToken != null) {
        uploadHeaders['X-Recovery-Token'] = recoveryToken;
      }
      const abort = new AbortController();
      uploadAbortRef.current = abort;
      uploadProgress.begin(
        uploadedFiles.reduce((sum, file) => sum + file.size, 0)
      );
      const request = await sendUpload('/api/upload/file', {
        headers: uploadHeaders,
        body,
        signal: abort.signal,
        onProgress: uploadProgress.report,
      });
      clearPendingUpload();
      lastAnswerServerMsRef.current = serverDateMs(request.headers);
      if (!isResend) recordSender(uploadedFiles, request);
      if (request.redirected) {
        return handleUploadRedirect(request, uploadedFiles);
      }
      if (request.status === 202) {
        leaveTo('/downloads?started=1');
        return true;
      }
      if (request.status !== 200) {
        return await handleUploadFailureResponse(request, uploadedFiles);
      }
      const deliveredDeckName = singleDeckName(request.headers);
      if (deliveredDeckName != null) {
        const finished = {
          recoveryToken,
          deckName: deliveredDeckName,
        };
        keptThisRun = (await keepLastDeck(finished)) && hasAnonIdCookie();
        keptForAccountRef.current = keptThisRun;
      }
      await applyConversionSuccess(request, conversionSuccessHandlers);
    } catch (error) {
      uploadProgress.end();
      keptForAccountRef.current = false;
      setDeckKeptForAccount(keptThisRun);
      if (isUploadCancelled(error)) {
        if (!unmountedRef.current) startOver();
        return false;
      }
      if (
        await waitForDroppedDeck(
          error,
          uploadedFiles,
          submittedAt,
          recoveryToken
        )
      ) {
        return true;
      }
      if (unmountedRef.current) return false;
      return handleUploadError(error, uploadedFiles, isRetry, submittedAt);
    } finally {
      uploadAbortRef.current = null;
      uploadProgress.end();
    }
    return true;
  };

  const cancelUpload = () => {
    const sending = uploadProgress.current();
    if (sending == null) return;
    track('upload_cancelled', {
      stage: 'uploading',
      by: 'button',
      percent_sent: sending.percent,
    });
    setUploadCancelled(true);
    uploadAbortRef.current?.abort();
    fileInputRef.current?.focus({ preventScroll: true });
  };

  const savePendingUpload = (
    files: File[],
    submittedAt: number,
    recoveryToken: string | null,
    aiFlagSent: string | null,
    claudeResend: boolean,
    sender: number | null | undefined,
    consent: { provider: string; switchMarker: string | null }
  ) => {
    const first = files[0];
    if (first == null) return;
    const guestSession = sender == null ? browserSessionForGuestRecord() : null;
    void getPendingUploadStore().save({
      files: withinStorableSize(files),
      filename: first.name,
      sizeBytes: files.reduce((sum, file) => sum + file.size, 0),
      submittedAt,
      recoveryToken,
      ownerId: sender ?? null,
      ownerUnknown: sender === undefined,
      ...(guestSession == null ? {} : { browserSession: guestSession }),
      aiFlag: aiFlagSent,
      aiProvider: consent.provider,
      ...(consent.switchMarker == null
        ? {}
        : { aiSwitchMarker: consent.switchMarker }),
      claudeResend,
      ...(claudeResend && lastAnswerServerMsRef.current != null
        ? { offeredAtServerMs: lastAnswerServerMsRef.current }
        : {}),
    });
  };

  // A refresh can land after the server already made the deck, so look for
  // it before offering to send the files again: a second send converts and
  // counts the cards twice.
  const restoreFinishedDeck = async (
    upload: PendingUpload,
    expectedState: ZoneState
  ): Promise<boolean> => {
    // Another flow (a held-deck claim, a pass resume, a new drop) may have
    // started while this looked: never put a recovered deck over it.
    const stillWanted = () => zoneStateRef.current === expectedState;
    const claudeOfferedAt =
      upload.claudeResend === true ? upload.offeredAtServerMs : undefined;
    if (isAuthenticated && upload.ownerId != null) {
      // With no server time a Claude resend's deck cannot be told from the one
      // its screen made, so the visitor decides with Continue.
      if (upload.claudeResend === true && claudeOfferedAt == null) return false;
      let uploads: UserUpload[];
      try {
        uploads = await get2ankiApi().getUploads();
      } catch {
        return false;
      }
      const recovered =
        claudeOfferedAt == null
          ? findRecoveredUpload(uploads, upload.filename, upload.submittedAt)
          : findRecoveredClaudeResend(
              uploads,
              upload.filename,
              claudeOfferedAt
            );
      if (recovered == null || !stillWanted()) return false;
      showMyDecksCopy(recovered);
      return true;
    }
    if (!isAuthenticated && upload.recoveryToken != null) {
      recoverySubmittedAtRef.current = upload.submittedAt;
      return fetchAnonymousCopy(
        { name: upload.filename, size: upload.sizeBytes },
        upload.recoveryToken,
        'reload',
        stillWanted
      );
    }
    return false;
  };

  // A file left by someone else on this browser is never offered: on a shared
  // computer it would land in the next person's account, and its name alone
  // says too much. One whose sender was never known goes only to a signed-out
  // page, and is held when picked up. A guest's goes only to the browser
  // session that sent it.
  const savedBySomeoneElse = (upload: PendingUpload): boolean => {
    if (
      upload.ownerId == null &&
      !isThisBrowserSession(upload.browserSession)
    ) {
      return true;
    }
    return upload.ownerUnknown === true
      ? currentOwnerId != null
      : upload.ownerId !== currentOwnerId;
  };

  const [resumeOffer, setResumeOffer] = useState<ResumeOffer | null>(null);
  const [resumeClosedKey, setResumeClosedKey] = useState<string | null>(null);
  const [lastDeckOnOffer, setLastDeckOnOffer] = useState(false);

  const settledOwnerKey =
    currentOwnerId == null ? 'signed-out' : String(currentOwnerId);
  const [firstLoadSettledFor, setFirstLoadSettledFor] = useState<string | null>(
    null
  );
  if (
    firstLoadSettledFor !== settledOwnerKey &&
    !userLocalsLoading &&
    cardUsage?.loading !== true
  ) {
    setFirstLoadSettledFor(settledOwnerKey);
  }
  const firstLoadSettled = firstLoadSettledFor === settledOwnerKey;

  const zoneIdle =
    zoneState === 'idle' &&
    validation == null &&
    !waitingForDeck &&
    firstLoadSettled &&
    !isUploadLocked &&
    !resumingPreview &&
    resumeOffer == null &&
    resumeClosedKey == null &&
    !lastDeckOnOffer &&
    passResumeNotice == null &&
    source === 'local' &&
    dropboxError == null &&
    driveError == null;
  const zoneLocked = atMonthlyLimit && zoneState === 'idle';
  useEffect(() => {
    reportUploadZoneActivity(zoneActivityOf(zoneIdle, zoneLocked));
  }, [zoneIdle, zoneLocked]);
  useEffect(() => () => reportUploadZoneActivity('absent'), []);
  const resumeCheckedRef = useRef(false);
  const resumedUploadRef = useRef(false);

  const offerReattach = (filename: string) => {
    setResumeOffer({ kind: 'reattach', filename });
    track('upload_reattach_shown');
    track('upload_resume_shown', { state: 'reattach' });
  };

  useEffect(() => {
    if (userLocalsLoading || sample || resumeCheckedRef.current) return;
    // Signed-out visitors get locals too, so a failed lookup means the viewer
    // is unknown: offer nothing rather than risk sending one person's file
    // under another person's account.
    if (userLocalsFailed) return;
    if (awaitingPassReturn) return;
    resumeCheckedRef.current = true;
    void (async () => {
      const upload = await getPendingUploadStore().load();
      if (zoneStateRef.current !== 'idle') return;
      if (upload == null) {
        const filename =
          globalThis.sessionStorage?.getItem(REATTACH_FILENAME_KEY) ?? '';
        if (filename.length > 0) offerReattach(filename);
        return;
      }
      if (savedBySomeoneElse(upload)) {
        clearPendingUpload();
        return;
      }
      if (await restoreFinishedDeck(upload, 'idle')) {
        track('upload_resume_shown', { state: 'ready' });
        return;
      }
      if (zoneStateRef.current !== 'idle') return;
      if (upload.files.length > 0) {
        setResumeOffer({ kind: 'continue', upload });
        track('upload_resume_shown', { state: 'continue' });
      } else {
        offerReattach(upload.filename);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userLocalsLoading, userLocalsFailed, awaitingPassReturn]);

  useEffect(() => {
    if (zoneState !== 'idle') {
      setResumeOffer(null);
      setResumeClosedKey(null);
    }
  }, [zoneState]);

  useEffect(() => {
    if (zoneState === 'success' && resumedUploadRef.current) {
      resumedUploadRef.current = false;
      track('upload_resume_succeeded');
    }
  }, [zoneState]);

  const handleResumeContinue = async () => {
    if (resumeOffer?.kind !== 'continue') return;
    const offered = resumeOffer.upload;
    setResumeOffer(null);
    track('upload_resume_clicked');
    await resumePendingUpload(offered);
  };

  const resumePendingUpload = async (offered: PendingUpload) => {
    setUploadingFiles(offered.files);
    setZoneState('converting');
    setProgressWidth(10);
    // Re-read the store: a logout in another tab empties it, another tab can
    // replace it, and the files must never go out under an account that did
    // not send them.
    const upload = await getPendingUploadStore().load();
    if (upload == null || upload.submittedAt !== offered.submittedAt) {
      setZoneState('idle');
      return;
    }
    if (savedBySomeoneElse(upload)) {
      if (upload.ownerUnknown === true) clearPendingUpload();
      setResumeClosedKey(
        sessionChangedKey(upload.ownerId, currentOwnerId != null)
      );
      setZoneState('idle');
      return;
    }
    if (upload.ownerUnknown === true) {
      clearPendingUpload();
      holdForUnknownSender();
      return;
    }
    if (await restoreFinishedDeck(upload, 'converting')) return;
    if (aiProviderSaving()) await aiProviderSaveSettled();
    const providerNow =
      offeredAiProviderIds(userLocals?.aiProviders).length >= 2
        ? (await readAccountAgain()).aiProvider
        : aiProviderId;
    if (unmountedRef.current) return;
    const consent: AiConsent = {
      provider: providerNow,
      switchMarker: aiSwitchMarker(),
    };
    // 'idle' is allowed: the converting state set above may not have been
    // rendered yet when this runs from an effect rather than a click.
    if (
      zoneStateRef.current !== 'converting' &&
      zoneStateRef.current !== 'idle'
    ) {
      return;
    }
    const formData = new FormData();
    for (const file of upload.files) {
      formData.append('pakker', file, file.name);
    }
    appendSavedCardSettings(formData);
    applyAnonymousAiFlag(formData, aiOn);
    const agreedProvider = upload.aiProvider ?? 'anthropic';
    const sameAiProvider =
      agreedProvider === consent.provider &&
      (upload.aiSwitchMarker ?? null) === consent.switchMarker;
    if (sameAiProvider && upload.aiFlag != null) {
      formData.set('claude-ai-flashcards', upload.aiFlag);
    }
    // A Claude resend cut off by a reload or a lost tab goes back as one.
    if (sameAiProvider && upload.claudeResend === true) {
      formData.set('pdf-page-pairs', 'false');
      CLAUDE_RESENDS.add(formData);
    }
    // The saved files go back under the account that saved them, even when
    // another tab signed in since this page last read the account.
    formData.set(KEPT_OWNER_FIELD, senderField(upload.ownerId));
    lastAnswerServerMsRef.current = upload.offeredAtServerMs ?? null;
    resumedUploadRef.current = true;
    keepSubmittedFiles(upload.files, upload.ownerId);
    void runFileUpload(
      formData,
      upload.files,
      false,
      'resume',
      consent,
      agreedProvider
    );
  };

  // A zip of notes handed over from Print or CSV: convert it straight away.
  // The upload card hands over the files from its convert step the same
  // way, each time with fresh router state, carrying the person's Claude
  // choice; a choice made there is the request's own, so the server's
  // default does not override it.
  const handoffTakenRef = useRef(false);
  const handoffPage = (gift: GiftHandoff | null): UploadPage => {
    if (gift == null) return 'deck_tool';
    return gift.from ?? uploadPageOf(location.pathname);
  };
  const giftHandoffTakenRef = useRef<unknown>(null);
  useEffect(() => {
    if (userLocalsLoading || sample) return;
    const gift = readGiftHandoff(location.state);
    if (gift != null && giftHandoffTakenRef.current === location.state) return;
    if (gift == null && handoffTakenRef.current) return;
    const handedOff = readHandoffFile(location.state);
    const handedOffFiles =
      gift?.files ?? (handedOff == null ? null : [handedOff]);
    if (handedOffFiles == null) return;
    if (gift == null) {
      handoffTakenRef.current = true;
    } else {
      giftHandoffTakenRef.current = location.state;
    }
    // Back, Forward or a reload must not convert the same file again.
    navigate(`${location.pathname}${location.search}`, {
      replace: true,
      state: null,
    });
    const formData = new FormData();
    for (const file of handedOffFiles) {
      formData.append('pakker', file, file.name);
    }
    appendSavedCardSettings(formData);
    applyAnonymousAiFlag(formData, aiOn);
    formData.set(UPLOAD_PAGE_FIELD, handoffPage(gift));
    formData.set(FILE_INPUT_FIELD, 'handoff');
    if (gift?.claude != null) {
      formData.set('claude-ai-flashcards', String(gift.claude));
      formData.set(GIFT_SWITCH_FIELD, 'true');
      formData.set(AI_CHOICE_AT_KEY, String(Math.floor(Date.now() / 1000)));
    }
    keepSubmittedFiles(handedOffFiles);
    void runFileUpload(formData, handedOffFiles, false, 'handoff');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, userLocalsLoading]);

  const handleResumeDismiss = () => {
    setResumeOffer(null);
    clearPendingUpload();
  };

  const handleSubmit = async (event: SyntheticEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const formData = buildFormData(form);
    applyAnonymousAiFlag(formData, aiOn);
    formData.set(UPLOAD_PAGE_FIELD, uploadPageOf(location.pathname));
    if (fileInputKindRef.current != null) {
      formData.set(FILE_INPUT_FIELD, fileInputKindRef.current);
    }
    const uploadedFiles = Array.from(fileInputRef.current?.files ?? []);
    keepSubmittedFiles(uploadedFiles);
    return runFileUpload(formData, uploadedFiles, false, 'submit');
  };

  const handleTrySample = async () => {
    if (zoneStateRef.current === 'converting') return;
    setSampleRun(true);
    setUploadingFiles([]);
    setZoneState('converting');
    track('sample_conversion_started');
    setProgressWidth(10);
    setShowFallback(false);
    try {
      const request = await globalThis.fetch('/api/upload/sample', {
        method: 'post',
      });
      if (request.status !== 200) {
        setSampleRun(false);
        setLocalError(toFriendlyThrownError(new Error(REJECTED_FALLBACK)));
        setZoneState('error');
        return;
      }
      await applyConversionSuccess(request, conversionSuccessHandlers);
    } catch (error) {
      setSampleRun(false);
      setLocalError(toFriendlyThrownError(error));
      setZoneState('error');
    }
  };

  // The user picked a structure from the empty-deck offer; the same files go
  // back with the chosen rule, and the server builds that deck.
  const handleRescueChoice = (rule: RescueRule, cards: number) => {
    const files = rescueFiles;
    if (files.length !== 1) return;
    void resendKeptFiles(
      `rescue:${rule}`,
      () => {
        track('upload_rescue_chosen', { rule, cards });
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        formData.set('rescue-rule', rule);
        // Rescue builds the chosen structure, never AI.
        applyAnonymousAiFlag(formData, false);
        setLocalError(null);
        setZoneState('converting');
        setProgressWidth(10);
        setShowFallback(false);
        return { formData, files, isRetry: false };
      },
      'send'
    );
  };

  // The folded-toggles notice: the option goes on for this and later uploads,
  // and the same files go back so the person sees the new deck at once.
  const handlePromoteFoldedToggles = () => {
    const files = rescueFiles;
    if (files.length === 0) return;
    const count = foldedToggleCount;
    void resendKeptFiles(
      'promoteNestedToggles',
      () => {
        track('folded_toggles_promoted', { count });
        saveValueInLocalStorage('promote-nested-toggles', 'true', null);
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        // The deck on screen came from the parser; never spend credits on it.
        formData.set('claude-ai-flashcards', 'false');
        setLocalError(null);
        setZoneState('converting');
        setProgressWidth(10);
        setShowFallback(false);
        return { formData, files, isRetry: false };
      },
      'send'
    );
  };

  // From the AI preview gate: build the deck from the same file without AI, the
  // free path up to the no-account cap. The AI flag is forced off so the server
  // runs the standard parser instead of another preview.
  const handleContinueWithoutAi = () => {
    const files = rescueFiles;
    if (files.length === 0) return;
    void resendKeptFiles(
      'continueWithoutAi',
      () => {
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        // The gate's explicit "continue without AI" choice.
        applyAnonymousAiFlag(formData, false);
        setAiPreviewCards(null);
        setLocalError(null);
        setZoneState('converting');
        setProgressWidth(10);
        setShowFallback(false);
        return { formData, files, isRetry: false };
      },
      'send'
    );
  };

  const handleNetworkRetry = () => {
    const files = networkRetryFiles;
    if (files == null || files.length === 0) return;
    const failedAttempt = lastFormDataRef.current;
    const retriesClaudeResend =
      failedAttempt != null &&
      CLAUDE_RESENDS.has(failedAttempt) &&
      consentStillHolds(aiConsentOnPage());
    void resendKeptFiles(
      'tryAgain',
      async (consent) => {
        const recoveryToken = recoveryTokenRef.current;
        if (!isAuthenticated && recoveryToken != null) {
          setZoneState('converting');
          if (await fetchAnonymousCopy(files[0], recoveryToken, 'retry')) {
            return null;
          }
        }
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        applyAnonymousAiFlag(formData, aiOn);
        // A Claude resend whose request never arrived goes again as one; any
        // other retry takes the settings on screen now.
        if (retriesClaudeResend && consentStillHolds(consent)) {
          for (const key of RETRY_KEEPS_AI_CHOICE) {
            const sent = failedAttempt.get(key);
            if (typeof sent === 'string') formData.set(key, sent);
          }
          CLAUDE_RESENDS.add(formData);
        }
        return { formData, files, isRetry: true };
      },
      retriesClaudeResend ? 'hold' : 'send'
    );
  };

  const isExistingApkgReject =
    zoneState === 'error' &&
    localError != null &&
    /already an Anki deck/i.test(localError.message);

  useEffect(() => {
    if (isExistingApkgReject) {
      track('apkg_reject_shown');
    }
  }, [isExistingApkgReject]);

  const idleDropZoneShown =
    zoneState === 'idle' && !validation && !isUploadLocked;
  const inlineZone = idleNotesTarget !== undefined;
  const zoneClassName = [
    formStyles.dropZone,
    idleDropZoneShown ? formStyles.dropZoneIdle : '',
    idleDropZoneShown && inlineZone ? formStyles.dropZoneInline : '',
    dropHover && zoneState === 'idle' ? formStyles.dropZoneActive : '',
    zoneState === 'converting' ? formStyles.dropZoneConverting : '',
    zoneState === 'success' ||
    zoneState === 'multiDeck' ||
    zoneState === 'heldReady'
      ? formStyles.dropZoneSuccess
      : '',
    zoneState === 'emptyDeck' || zoneState === 'imageOnly'
      ? formStyles.dropZoneEmpty
      : '',
    zoneState === 'error' && !isExistingApkgReject
      ? formStyles.dropZoneError
      : '',
    isExistingApkgReject ? formStyles.dropZoneRedirect : '',
    zoneState === 'limitReached' ? formStyles.dropZoneLimit : '',
    zoneState === 'lockedPdf' ||
    zoneState === 'heldForSignup' ||
    zoneState === 'claimingHeld' ||
    zoneState === 'heldExpired'
      ? formStyles.dropZoneLocked
      : '',
    isUploadLocked && zoneState === 'idle' ? formStyles.dropZoneLimitWall : '',
    validation?.status === 'warning' ? formStyles.dropZoneWarning : '',
    validation?.status === 'error' ? formStyles.dropZoneError : '',
    validation?.status === 'info' ? formStyles.dropZoneInfo : '',
  ]
    .filter(Boolean)
    .join(' ');

  const renderValidationState = () => {
    const isAlert =
      validation?.status === 'error' || validation?.status === 'warning';
    return (
      <div className={formStyles.stateContent}>
        {isAlert ? (
          <WarningIcon className={formStyles.iconWarning} />
        ) : (
          <InfoIcon className={formStyles.icon} />
        )}
        <p className={formStyles.validationTitle}>{validation?.title}</p>
        <p className={formStyles.validationBody}>{validation?.body}</p>
        <div className={formStyles.validationActions}>
          {validation?.actionLink != null && (
            <Link
              to={validation.actionLink.href}
              className={formStyles.actionButton}
            >
              {validation.actionLink.label}
            </Link>
          )}
          <button
            type="button"
            className={
              validation?.actionLink == null
                ? formStyles.actionButton
                : formStyles.resetLink
            }
            onClick={(e) => {
              e.preventDefault();
              resetValidation();
              if (fileInputRef.current) {
                fileInputRef.current.value = '';
              }
            }}
          >
            {t('upload.validation.pickDifferent')}
          </button>
          {validation?.blocking !== true && (
            <button
              type="button"
              className={formStyles.resetLink}
              onClick={(e) => {
                e.preventDefault();
                if (
                  validation?.code === 'markdown' ||
                  validation?.code === 'markdown_zip'
                ) {
                  track('upload_guardrail_overridden', {
                    kind: validation.code,
                  });
                }
                resetValidation();
                submitFiles();
              }}
            >
              {validation?.continueLabel}
            </button>
          )}
        </div>
      </div>
    );
  };

  const remoteSourceLabel = (): string | null => {
    if (driveFilename) return 'Google Drive';
    if (dropboxFilename) return 'Dropbox';
    return null;
  };

  const convertingFileLine = (): { name: string; size: string | null } => {
    const files = uploadingFiles;
    if (files.length === 0) return { name: '', size: null };
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    return {
      name:
        files.length === 1
          ? files[0].name
          : t('upload.form.fileCount', { count: files.length }),
      size: formatFileSize(
        totalBytes > 0 ? Math.max(totalBytes, 1024) : totalBytes
      ),
    };
  };

  const uploadTimeLeft = (sending: UploadProgressView): string | null => {
    if (sending.secondsLeft == null) return null;
    if (sending.secondsLeft < 60) return t('upload.form.uploadUnderAMinute');
    return t('upload.form.uploadMinutesLeft', {
      count: Math.round(sending.secondsLeft / 60),
    });
  };

  const uploadNote = (sending: UploadProgressView): string => {
    if (sending.stalled) return t('upload.form.uploadStalled');
    if (sending.tooSlowToFinish) {
      return t('upload.form.uploadTooSlow', {
        minutes: UPLOAD_TIME_LIMIT_SECONDS / 60,
      });
    }
    return t('upload.form.uploadKeepOpen');
  };

  const renderSendingProgress = (sending: UploadProgressView) => {
    const timeLeft = uploadTimeLeft(sending);
    const amount = t('upload.form.uploadAmount', {
      sent: formatFileSize(sending.sentBytes),
      total: formatFileSize(sending.totalBytes),
    });
    const figures = timeLeft == null ? amount : `${amount} · ${timeLeft}`;
    return (
      <>
        <div className={formStyles.progressBlock}>
          <p className={formStyles.uploadPercent}>
            {t('upload.form.uploading', { percent: sending.percent })}
          </p>
          <div
            className={formStyles.progressTrack}
            role="progressbar"
            aria-label={t('upload.form.uploadProgressLabel')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={sending.percent}
            aria-valuetext={figures}
          >
            <div
              className={formStyles.progressFillSending}
              style={{ width: `${sending.percent}%` }}
            />
          </div>
          <p className={formStyles.uploadAmount} data-testid="upload-progress">
            {figures}
          </p>
        </div>
        <div className={formStyles.progressActions}>
          <button
            type="button"
            className={formStyles.secondaryButton}
            onClick={cancelUpload}
          >
            <CloseIcon className={formStyles.buttonIcon} />
            {t('upload.form.cancelUpload')}
          </button>
          <p
            className={
              sending.stalled || sending.tooSlowToFinish
                ? formStyles.uploadWarning
                : formStyles.slowNote
            }
          >
            {uploadNote(sending)}
          </p>
        </div>
      </>
    );
  };

  const makingDeckLine = (
    remoteFilename: string | null,
    remoteSource: string | null,
    uploaded: boolean
  ): string => {
    if (remoteFilename && remoteSource) {
      return t('upload.form.fetching', {
        filename: remoteFilename,
        source: remoteSource,
      });
    }
    if (uploaded) return t('upload.form.uploadedMakingDeck');
    return t('upload.form.makingDeck');
  };

  const renderActivityTrack = () => (
    <div
      className={formStyles.activityTrack}
      data-testid="activity-track"
      aria-hidden="true"
    >
      <div className={formStyles.activityFill} />
    </div>
  );

  const makingDeckNote = (): string | null => {
    if (waitingForDeck) return null;
    if (progressSlow) return t('upload.form.makingDeckSlow');
    return t('upload.page.step2Body');
  };

  const renderMakingDeckProgress = (
    remoteFilename: string | null,
    remoteSource: string | null
  ) => {
    const uploaded = uploadProgress.wasShown && !waitingForDeck;
    const note = makingDeckNote();
    return (
      <>
        <p className={formStyles.statusHeading}>
          {makingDeckLine(remoteFilename, remoteSource, uploaded)}
        </p>
        {renderActivityTrack()}
        {note != null && <p className={formStyles.slowNote}>{note}</p>}
      </>
    );
  };

  const renderConvertingState = () => {
    const remoteFilename = driveFilename ?? dropboxFilename;
    const remoteSource = remoteSourceLabel();
    const fileLine =
      remoteFilename == null
        ? convertingFileLine()
        : { name: remoteFilename, size: null };
    return (
      <div className={formStyles.stateContent}>
        <div className={formStyles.fileRow}>
          <span className={formStyles.fileTile} aria-hidden="true">
            <FileIcon />
          </span>
          <p
            className={formStyles.fileLine}
            data-hj-suppress
            data-testid="converting-file-line"
          >
            <span className={formStyles.fileLineName}>{fileLine.name}</span>
            {fileLine.size != null && (
              <span className={formStyles.fileLineSize}>
                {' · '}
                {fileLine.size}
              </span>
            )}
          </p>
        </div>
        {uploadProgress.view == null
          ? renderMakingDeckProgress(remoteFilename, remoteSource)
          : renderSendingProgress(uploadProgress.view)}
        {waitingForDeck && (
          <>
            <p className={formStyles.statusText} role="status">
              {t(
                isAuthenticated
                  ? 'upload.form.waitingForDeckSignedIn'
                  : 'upload.form.waitingForDeck'
              )}
            </p>
            <button
              type="button"
              className={formStyles.resetLink}
              onClick={() => stopWaitingRef.current?.()}
            >
              {t('upload.form.stopWaiting')}
            </button>
          </>
        )}
      </div>
    );
  };

  const renderMcqDrawer = () => (
    <div className={formStyles.mcqDrawer}>
      <p className={formStyles.mcqDrawerHeading}>
        {t('upload.form.mcqPreviewHeading')}
      </p>
      {mcqShowAnswer ? (
        <>
          <p className={formStyles.mcqDrawerQuestion}>
            {t('upload.form.mcqAnswerNote')}
          </p>
          <button
            type="button"
            className={formStyles.mcqDrawerToggle}
            onClick={() => setMcqShowAnswer(false)}
          >
            {t('ankify:reviewer.showQuestion')}
          </button>
        </>
      ) : (
        <>
          <p className={formStyles.mcqDrawerQuestion}>
            {t('upload.form.mcqSummary', { count: mcqCount })}
          </p>
          <button
            type="button"
            className={formStyles.mcqDrawerToggle}
            onClick={() => setMcqShowAnswer(true)}
          >
            {t('ankify:reviewer.showAnswer')}
          </button>
        </>
      )}
    </div>
  );

  const successOffer = resolveSuccessOffer({
    anonymous: userLocals != null && userLocals.user?.email == null,
  });

  const renderClaudeResendHeld = (
    providerChangedKey = 'upload.form.claudeResendProviderChanged'
  ) =>
    claudeResendHeld != null && (
      <p className={formStyles.warningInline} role="alert">
        {claudeResendHeld === 'unconfirmed'
          ? t('upload.form.claudeResendUnconfirmed')
          : t(providerChangedKey, {
              provider: aiProviderCompany(aiProviderId),
              option: t(wordLayoutLabelKey('claude')),
            })}
      </p>
    );

  // The drop zone the picker opens from is disabled until the reset renders,
  // and a picker opened later than the tap is blocked by the browser. The
  // button sits inside the drop zone's label, which must not open it again.
  const chooseFileAgain = (event: SyntheticEvent) => {
    event.preventDefault();
    flushSync(startOver);
    fileInputRef.current?.click();
  };

  // After a refusal the server's word on the session counts, before the page
  // has read the account again.
  const sessionSignedIn =
    ownerChanged && typeof localError?.signed_in === 'boolean'
      ? localError.signed_in
      : currentOwnerId != null;

  const signInChangedKey = (): string =>
    sessionChangedKey(rescueFilesOwner, sessionSignedIn);

  const renderChooseFileAgain = (key: string, signInLink: boolean) => (
    <div className={formStyles.aiRescueActions}>
      <p className={formStyles.rescueLead}>{t(key)}</p>
      <button
        type="button"
        className={formStyles.aiRescueButton}
        onClick={chooseFileAgain}
      >
        {t('upload.form.chooseFileAgain')}
      </button>
      {signInLink && (
        <Link to="/login?redirect=/upload" className={formStyles.resetLink}>
          {t('passFirst:signIn')}
        </Link>
      )}
    </div>
  );

  const renderSignInChanged = () =>
    renderChooseFileAgain(signInChangedKey(), !sessionSignedIn);

  const freeCardsLeft = (): { left: number; limit: number } | null => {
    if (!isAuthenticated || isPaying || sampleRun || cardsHeldBack > 0) {
      return null;
    }
    if (userLocals?.user?.patreon === true) return null;
    if (userLocals?.locals?.passKind != null) return null;
    const usage = usageRead.data;
    if (
      usage == null ||
      usage.unlimited ||
      usageRead.isFetching ||
      usageRead.dataUpdatedAt <= usageStaleBefore
    ) {
      return null;
    }
    return {
      left: Math.max(0, usage.cards_limit - usage.cards_used),
      limit: usage.cards_limit,
    };
  };

  const renderFreeCardsLeft = () => {
    const allowance = freeCardsLeft();
    if (allowance == null) return null;
    return (
      <p className={formStyles.allowanceLine} data-testid="free-cards-left">
        <Trans
          t={t}
          i18nKey="upload.form.freeCardsLeft"
          values={allowance}
          components={{ count: <span className={formStyles.mono} /> }}
        />
      </p>
    );
  };

  const downloadButtonShown = Boolean(downloadLink) && cardCount !== 0;
  const accountOfferShown =
    successOffer === 'anon_signup' && cardsHeldBack === 0 && !sampleRun;
  const DeckHeading = deckHeadingLevel === 3 ? 'h3' : 'h2';

  const renderSuccessState = () => (
    <div className={`${formStyles.stateContent} ${formStyles.resultContent}`}>
      <p className={formStyles.readyStatus}>
        <CheckCircleIcon className={formStyles.readyIcon} />
        {t('upload.form.deckReady')}
      </p>
      {deckTitle(deckName) !== '' && (
        <DeckHeading className={formStyles.deckTitle} data-hj-suppress>
          {deckTitle(deckName)}
        </DeckHeading>
      )}
      {cardCount != null && (
        <ConversionResult variant="success" count={cardCount} />
      )}
      {sampleRun && (
        <>
          <p className={formStyles.successSecondary}>
            {t('upload.form.sampleSuccessNote')}
          </p>
          <p className={formStyles.successSecondary}>
            {t('upload.form.sampleOptionsNote')}
          </p>
        </>
      )}
      {aiPreviewUnavailable && (
        <p className={formStyles.successSecondary} role="status">
          {t('aiPreview:unavailableNotice')}
        </p>
      )}
      {mcqCount > 0 && (
        <>
          <button
            type="button"
            className={formStyles.mcqBadge}
            onClick={() => setMcqDrawerOpen((prev) => !prev)}
            aria-expanded={mcqDrawerOpen}
          >
            {t('upload.form.multipleChoice', { count: mcqCount })}
            {mcqSkippedCount > 0 && (
              <span
                className={formStyles.mcqSkipped}
                title={t('upload.form.mcqSkippedHint')}
              >
                ,&nbsp;
                {t('upload.form.mcqSkipped', { count: mcqSkippedCount })}
              </span>
            )}
          </button>
          {mcqDrawerOpen && renderMcqDrawer()}
        </>
      )}
      {downloadRecovered && downloadLink ? (
        <>
          <p className={formStyles.successSecondary}>
            {anonCopyRecovered
              ? t('upload.form.downloadRecoveredNoteAnon')
              : t('upload.form.downloadRecoveredNote')}
          </p>
          <a
            href={downloadLink}
            download={getDownloadFileName(deckName || 'Untitled')}
            className={formStyles.downloadButton}
            onClick={() => {
              fireAnalyticsEvent('deck_downloaded');
              track('deck_downloaded', {
                source: anonCopyRecovered ? 'anon_recovery' : 'key_fallback',
              });
            }}
          >
            <DownloadIcon className={formStyles.buttonIcon} />
            {t('upload.form.downloadDeck')}
          </a>
        </>
      ) : (
        <>
          {downloadButtonShown && (
            <button
              type="button"
              className={
                sampleRun || accountOfferShown
                  ? formStyles.secondaryButton
                  : formStyles.downloadButton
              }
              onClick={() => downloadRef.current?.click()}
            >
              <DownloadIcon className={formStyles.buttonIcon} />
              {t('upload.form.downloadDeck')}
            </button>
          )}
          {successOffer !== 'anon_signup' && (
            <p className={formStyles.successSecondary} data-hj-suppress>
              {t('upload.form.savedToDownloads', { deckName })}
            </p>
          )}
        </>
      )}
      {wordLayoutMade != null && !downloadRecovered && blankBackCount === 0 && (
        <p className={formStyles.successSecondary}>
          {t('wordLayout:madeUsing', {
            layout: t(wordLayoutLabelKey(wordLayoutMade.layout)),
          })}
        </p>
      )}
      {wordLayoutMade != null &&
        wordLayoutGuessedFrom != null &&
        rescueFiles.length === 1 &&
        !downloadRecovered &&
        blankBackCount === 0 && (
          <button
            type="button"
            className={formStyles.resetLink}
            onClick={() =>
              openWordLayoutChoice(wordLayoutGuessedFrom, wordLayoutMade.layout)
            }
          >
            {t('wordLayout:chooseInstead')}
          </button>
        )}
      {wordLayoutMade?.remembered === true &&
        !downloadRecovered &&
        blankBackCount === 0 && (
          <p className={formStyles.successSecondary}>
            {t('wordLayout:savedForWord')}{' '}
            <Link to="/card-options?returnTo=/upload#word-layout">
              {t('wordLayout:savedForWordLink')}
            </Link>
            .
          </p>
        )}
      {renderFreeCardsLeft()}
      {isAuthenticated && cardsHeldBack > 0 && cardCount != null && (
        <MonthlyLimitPartialOffer
          delivered={cardCount}
          heldBack={cardsHeldBack}
          saved={heldForPlan}
          deckCardCap={deckCardCap}
        />
      )}
      {creditsUsed > 0 && (
        <p className={formStyles.successSecondary}>
          {t('upload.form.creditsUsed', { count: creditsUsed })}
        </p>
      )}
      <div className={formStyles.noticeList}>
        {warningMessage && (
          <p className={formStyles.warningInline}>
            {displayedUploadWarning(t, warningMessage, warningCode)}
            {warningCode === AI_CREDITS_WARNING_CODE && (
              <BuyCreditsButton
                source="credits_conversion"
                variant="secondary"
              />
            )}
          </p>
        )}
        {droppedImageCount > 0 && (
          <div className={formStyles.warningInline}>
            <ImageDropNotice
              count={droppedImageCount}
              source={imageDropSource()}
              expiredCount={expiredNotionImageCount}
            />
          </div>
        )}
        {emptyBackCount > 0 && (
          <div className={formStyles.warningInline}>
            <EmptyBackNotice count={emptyBackCount} source={emptyBackSource} />
          </div>
        )}
        {blankBackCount > 0 && (
          <div className={formStyles.warningInline}>
            <EmptyBackNotice
              count={blankBackCount}
              source={blankBackSource()}
            />
          </div>
        )}
        {cardsLeftOut > 0 && (
          <div className={formStyles.warningInline}>
            <EmptyBackNotice count={cardsLeftOut} source="leftOut" />
          </div>
        )}
        {cherrySkippedCount > 0 && (
          <div className={formStyles.warningInline}>
            <CherrySkippedNotice
              count={cherrySkippedCount}
              returnTo="/upload"
            />
          </div>
        )}
        {coloredTextPageCount > 0 && (
          <div className={formStyles.warningInline}>
            <ColorFlattenedNotice count={coloredTextPageCount} />
          </div>
        )}
        {overSplit && (
          <div className={formStyles.warningInline}>
            <OverSplitNotice cardCount={cardCount} />
          </div>
        )}
        {structureRescuedRule != null && (
          <div className={formStyles.warningInline}>
            <StructureRescuedNotice
              rule={structureRescuedRule}
              source="upload"
            />
          </div>
        )}
        {pdfFallbackMode != null && (
          <div className={formStyles.warningInline}>
            <p>
              {t(
                pdfFallbackMode === 'single'
                  ? 'upload.form.pdfFallbackSingleNote'
                  : 'upload.form.pdfFallbackPairsNote'
              )}
            </p>
            {pdfLayoutSwitchOffered && rescueFiles.length > 0
              ? renderPdfLayoutSwitch(pdfFallbackMode)
              : readRememberedPdfFallback() != null && (
                  <button
                    type="button"
                    className={formStyles.resetLink}
                    onClick={handleForgetPdfFallback}
                  >
                    {t('upload.form.pdfFallbackAskAgain')}
                  </button>
                )}
          </div>
        )}
      </div>
      {foldedToggleCount > 0 &&
        cardsHeldBack === 0 &&
        !downloadRecovered &&
        !isUploadLocked && (
          <FoldedTogglesNotice
            count={foldedToggleCount}
            onPromote={
              rescueFiles.length > 0 && !keptFilesBelongElsewhere
                ? handlePromoteFoldedToggles
                : undefined
            }
            actionLabel={resendLabel(
              'promoteNestedToggles',
              t('upload.foldedToggles.action')
            )}
            disabled={resendPending}
            busy={resendTapped === 'promoteNestedToggles'}
            countsTowardLimit={
              isAuthenticated && !isPaying && cardUsage?.unlimited !== true
            }
          />
        )}
      {thinNoticeDeck && !switchLineShown && thinNoticeReason != null && (
        <div className={formStyles.warningInline}>
          <ThinDeckNotice
            reason={thinNoticeReason}
            cards={cardCount}
            skipped={0}
            surface="upload"
          />
          {thinNoticeReason === 'fewCardsNoCredits' && (
            <BuyCreditsButton source="credits_conversion" variant="secondary" />
          )}
        </div>
      )}
      {giftRedoOffered && !switchLineShown && (
        <div className={formStyles.aiRescueActions}>
          <p className={formStyles.rescueLead}>{t('aiGift:redo')}</p>
          <button
            type="button"
            className={formStyles.aiRescueButton}
            disabled={resendPending}
            aria-busy={resendTapped === 'giftRedo'}
            onClick={() =>
              rerunWithAi(rescueFiles, 'giftRedo', () =>
                track('ai_gift_redo_clicked')
              )
            }
          >
            {resendLabel('giftRedo', t('aiGift:redoAction'))}
          </button>
        </div>
      )}
      {renderClaudeResendHeld()}
      {switchLineShown && renderSignInChanged()}
      {accountOfferShown && (
        <CreateAccountNotice
          deckName={deckName}
          secondary={downloadRecovered}
          keptForAccount={deckKeptForAccount}
        />
      )}
      <div className={formStyles.resultActions}>
        <button
          type="button"
          className={
            sampleRun ? formStyles.primaryButton : formStyles.secondaryButton
          }
          onClick={() => {
            fireAnalyticsEvent('make_another_deck_clicked');
            track(
              'make_another_deck_clicked',
              sampleRun ? { source: 'sample' } : undefined
            );
            resetForm();
          }}
        >
          {sampleRun
            ? t('upload.form.convertYourOwn')
            : t('upload.form.makeAnother')}
        </button>
      </div>
      {cardsHeldBack === 0 && (
        <div className={formStyles.feedbackPrompt}>
          <p className={formStyles.feedbackLabel}>
            {t('upload.form.feedbackLabel')}
          </p>
          <FeedbackWidget
            page="/upload"
            compact
            context={{
              fileFormat: sampleRun ? null : uploadFileFormat(rescueFiles),
              outcome: 'success',
            }}
          />
        </div>
      )}
    </div>
  );

  const renderMultiDeckState = () => {
    if (batchResult == null) return null;
    const { decks, bulkUrl, deckCount, warning, warningCode } = batchResult;
    const onDeckDownload = () => {
      fireAnalyticsEvent('deck_downloaded');
      track('deck_downloaded');
    };
    return (
      <div className={`${formStyles.stateContent} ${formStyles.resultContent}`}>
        <p className={formStyles.readyStatus}>
          <CheckCircleIcon className={formStyles.readyIcon} />
          {t('upload.form.decksReady', { count: deckCount })}
        </p>
        {warning && (
          <p className={formStyles.warningInline}>
            {displayedUploadWarning(t, warning, warningCode)}
            {warningCode === AI_CREDITS_WARNING_CODE && (
              <BuyCreditsButton
                source="credits_conversion"
                variant="secondary"
              />
            )}
          </p>
        )}
        {droppedImageCount > 0 && (
          <div className={formStyles.warningInline}>
            <ImageDropNotice
              count={droppedImageCount}
              source={imageDropSource()}
              multipleDecks
              expiredCount={expiredNotionImageCount}
            />
          </div>
        )}
        {emptyBackCount > 0 && (
          <div className={formStyles.warningInline}>
            <EmptyBackNotice count={emptyBackCount} multipleDecks />
          </div>
        )}
        {blankBackCount > 0 && (
          <div className={formStyles.warningInline}>
            <EmptyBackNotice
              count={blankBackCount}
              source={blankBackSource()}
            />
          </div>
        )}
        {coloredTextPageCount > 0 && (
          <div className={formStyles.warningInline}>
            <ColorFlattenedNotice count={coloredTextPageCount} multipleDecks />
          </div>
        )}
        {structureRescuedRule != null && (
          <div className={formStyles.warningInline}>
            <StructureRescuedNotice
              rule={structureRescuedRule}
              source="upload"
            />
          </div>
        )}
        <ul className={formStyles.deckList}>
          {decks.map((deck, index) => (
            <li key={deck.filename} className={formStyles.deckRow}>
              <span
                id={`upload-batch-deck-name-${index}`}
                className={formStyles.deckRowName}
                data-hj-suppress
              >
                {deck.name}
              </span>
              <a
                href={deck.downloadUrl}
                download
                aria-describedby={`upload-batch-deck-name-${index}`}
                className={formStyles.deckRowDownload}
                onClick={onDeckDownload}
              >
                {t('upload.form.download')}
              </a>
            </li>
          ))}
        </ul>
        <a
          href={bulkUrl}
          download
          className={formStyles.actionButton}
          onClick={onDeckDownload}
        >
          {t('upload.form.downloadAll')}
        </a>
        <p className={formStyles.successSecondary}>
          {t('upload.form.linksExpire')}
        </p>
        <button
          type="button"
          className={formStyles.resetLink}
          onClick={startOver}
        >
          {t('upload.form.makeMore')}
        </button>
      </div>
    );
  };

  const renderAiControl = () =>
    aiRescueState != null && (
      <>
        {(aiRescueState === 'anon' || aiRescueState === 'free') && (
          <Link
            to="/pricing/"
            className={formStyles.aiRescueButton}
            onClick={() =>
              track('upload_ai_rescue_clicked', { state: aiRescueState })
            }
          >
            {t('upload.form.aiRescueUpgrade')}
          </Link>
        )}
        {aiRescueState === 'paying' && (
          <button
            type="button"
            className={formStyles.aiRescueButton}
            disabled={resendPending}
            aria-busy={resendTapped === 'aiRescue'}
            onClick={() => handleAiRescue('aiRescue')}
          >
            {resendLabel('aiRescue', t('upload.form.aiRescueMake'))}
          </button>
        )}
        {renderClaudeResendHeld()}
      </>
    );
  const renderAiActions = () =>
    aiRescueState != null && (
      <div className={formStyles.aiRescueActions}>
        <p className={formStyles.rescueLead}>{t('upload.form.aiRescueLead')}</p>
        {renderAiControl()}
      </div>
    );
  const renderEmptyDeckBody = () => {
    if (localError?.code === 'markdown_likely_lossy') {
      return (
        <p className={formStyles.emptyBody}>
          {t('upload.form.emptyMarkdownLossy')}
        </p>
      );
    }
    if (localError?.empty_reason === 'all_filtered') {
      return (
        <p className={formStyles.emptyBody}>
          {t('upload.form.emptyAllFiltered')}
        </p>
      );
    }
    if (driveMimeType === 'application/vnd.google-apps.document') {
      return (
        <p className={formStyles.emptyBody}>
          <Trans
            t={t}
            i18nKey="upload.form.emptyGoogleDoc"
            components={{
              exampleLink: (
                <DocsLink href="/documentation/help/common-problems/#my-google-doc-converted-to-0-cards" />
              ),
            }}
          />
        </p>
      );
    }
    if (driveMimeType === 'application/vnd.google-apps.spreadsheet') {
      return (
        <p className={formStyles.emptyBody}>{t('upload.form.emptySheet')}</p>
      );
    }
    if (driveMimeType === 'application/vnd.google-apps.presentation') {
      return (
        <p className={formStyles.emptyBody}>{t('upload.form.emptySlides')}</p>
      );
    }
    if (/\.txt$/i.test(currentFilename())) {
      const proseWithButton =
        localError?.empty_reason === 'no_toggles' && aiRescueState === 'paying';
      const proseWithUpgrade =
        localError?.empty_reason === 'no_toggles' &&
        (aiRescueState === 'anon' || aiRescueState === 'free');
      return (
        <>
          <p className={formStyles.emptyBody}>
            {proseWithButton ? (
              <Trans
                t={t}
                i18nKey="upload.form.emptyTextProse"
                values={{ button: t('upload.form.aiRescueMake') }}
                components={{
                  problemsLink: (
                    <DocsLink href="/documentation/help/common-problems/" />
                  ),
                }}
              />
            ) : (
              <Trans
                t={t}
                i18nKey="upload.form.emptyTextFile"
                components={{
                  problemsLink: (
                    <DocsLink href="/documentation/help/common-problems/" />
                  ),
                }}
              />
            )}
          </p>
          {proseWithButton && (
            <div className={formStyles.aiRescueActions}>
              {renderAiControl()}
            </div>
          )}
          {proseWithUpgrade && renderAiActions()}
        </>
      );
    }
    const commonProblems = (
      <>
        {t('upload.form.seeCommonProblemsPrefix')}
        <a href="/documentation/help/common-problems/">
          {t('upload.form.commonProblems')}
        </a>
        {t('upload.form.seeCommonProblemsSuffix')}
      </>
    );
    const aiActions = renderAiActions();
    const rescueSlot =
      rescueFiles.length === 1 ? (localError?.rescue ?? []) : [];
    const signInChanged = switchLineShown ? renderSignInChanged() : null;
    const rescue = keptFilesBelongElsewhere ? [] : rescueSlot;
    const rescueActions = rescue.length > 0 && (
      <div className={formStyles.rescueActions}>
        <p className={formStyles.rescueLead}>{t('upload.form.rescueLead')}</p>
        {rescue.map((candidate) => (
          <div key={candidate.rule} className={formStyles.rescueOption}>
            <button
              type="button"
              className={formStyles.rescueButton}
              disabled={resendPending}
              aria-busy={resendTapped === `rescue:${candidate.rule}`}
              onClick={() =>
                handleRescueChoice(candidate.rule, candidate.cards)
              }
            >
              {resendLabel(
                `rescue:${candidate.rule}`,
                t(`upload.form.${RESCUE_LABEL_KEYS.get(candidate.rule)}`, {
                  count: candidate.cards,
                  n: formatCount(candidate.cards),
                })
              )}
            </button>
            {candidate.sample != null && candidate.sample.length > 0 && (
              <ul className={formStyles.rescueSample} role="list">
                {candidate.sample.map((card, index) => (
                  <li key={index}>
                    <span className={formStyles.rescueSampleFront} dir="auto">
                      {card.front}
                    </span>
                    {card.back !== card.front && (
                      <span className={formStyles.rescueSampleBack} dir="auto">
                        {card.back}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
    const reading = localError?.reading;
    if (reading != null) {
      const copy = describeEmptyReading(
        reading,
        t,
        i18n.language,
        localError?.empty_reason,
        rescue.length > 0
      );
      return (
        <>
          <p className={formStyles.emptyReading}>{copy.text}</p>
          {signInChanged}
          {rescueActions}
          {aiActions}
          <p className={formStyles.emptyBody}>
            {copy.next != null && `${t(`upload.form.${copy.next}`)} `}
            {commonProblems}
          </p>
        </>
      );
    }
    if (rescue.length > 0) {
      return (
        <>
          {rescueActions}
          {aiActions}
          <p className={formStyles.emptyBody}>{commonProblems}</p>
        </>
      );
    }
    return (
      <>
        <p className={formStyles.emptyBody}>
          {t('upload.form.noCardsBody')} {commonProblems}
        </p>
        {signInChanged}
        {aiActions}
      </>
    );
  };

  const imageDropSource = (): 'pdf' | 'upload' | 'notionHtml' | 'plainText' => {
    if (imageDropReason === 'notion_html_no_folder') {
      return 'notionHtml';
    }
    if (imageDropReason === 'plain_text_fallback') {
      return 'plainText';
    }
    const remote = driveFilename ?? dropboxFilename;
    if (remote) {
      return remote.toLowerCase().endsWith('.pdf') ? 'pdf' : 'upload';
    }
    const files = Array.from(fileInputRef.current?.files ?? []);
    const allPdf =
      files.length > 0 &&
      files.every((f) => f.name.toLowerCase().endsWith('.pdf'));
    return allPdf ? 'pdf' : 'upload';
  };

  const renderEmptyDeckState = () => {
    const isGoogleDriveFile =
      driveMimeType?.startsWith('application/vnd.google-apps.') ?? false;
    const emptyTitle = isGoogleDriveFile
      ? t('upload.form.noCardsInFile', {
          filename: driveFilename ?? 'your file',
        })
      : t('upload.form.noCardsTitle');

    return (
      <div className={formStyles.stateContent}>
        <WarningIcon className={formStyles.iconWarning} />
        <p className={formStyles.emptyTitle}>{emptyTitle}</p>
        {renderEmptyDeckBody()}
        <div className={formStyles.emptyActions}>
          {downloadLink && (
            <button
              type="button"
              className={formStyles.emptyDownloadButton}
              onClick={() => downloadRef.current?.click()}
            >
              {t('upload.form.downloadEmpty')}
            </button>
          )}
          <button
            type="button"
            className={formStyles.resetLink}
            onClick={startOver}
          >
            {t('upload.form.tryDifferent')}
          </button>
        </div>
      </div>
    );
  };

  const saveFilenameForReattach = (filename: string | null) => {
    if (filename != null && filename.length > 0) {
      globalThis.sessionStorage?.setItem(REATTACH_FILENAME_KEY, filename);
    }
  };

  const limitWallCopy = () => {
    const isFileSize = limitInfo?.kind === 'file_size';
    const cardsUsed = cardUsage?.cards_used ?? 0;
    const monthlyLimit =
      isFileSize || showSignInPrompt ? null : limitInfo?.monthlyLimit;
    const monthlyCopy =
      monthlyLimit == null
        ? null
        : monthlyLimitCopy(t, i18n.language, monthlyLimit);
    let title: string;
    if (isFileSize) {
      title = t('upload.limit.fileTooBig', {
        limit: megabytesLabel(UPLOAD_FILE_FREE_MAX_BYTES),
      });
    } else if (monthlyCopy != null) {
      title = monthlyCopy.title;
    } else if (cardsUsed >= 100) {
      title = t('upload.limit.allCardsUsed', { limit: 100 });
    } else {
      title = t('upload.limit.overFreeLimit', { limit: 100 });
    }
    return { isFileSize, monthlyCopy, title };
  };

  const renderLimitState = () => {
    const { isFileSize, monthlyCopy, title } = limitWallCopy();
    const limitContext = showSignInPrompt ? 'anonymous' : 'logged_in';
    const displayedFilename = decodeFilename(limitInfo?.filename ?? null);
    let description: string;
    if (monthlyCopy != null) {
      description = `${monthlyCopy.usage} ${monthlyCopy.plan}`;
    } else if (isFileSize) {
      const oversizedFileName = decodeFilename(
        limitInfo?.oversizedFileName ?? null
      );
      description = `${t(oversizedUploadStepKey(oversizedFileName))} ${t(getFileLimitUpgradeKey(limitContext))}`;
    } else {
      description = t(getCardLimitDescriptionKey(limitContext));
    }

    return (
      <div className={formStyles.limitContent}>
        <p className={formStyles.limitTitle}>{title}</p>
        <p className={formStyles.limitDescription}>{description}</p>
        {displayedFilename && (
          <span className={formStyles.limitFilename} data-hj-suppress>
            {displayedFilename}
            {isFileSize && limitInfo?.fileSizeBytes != null && (
              <>, {formatFileSize(limitInfo.fileSizeBytes)}</>
            )}
          </span>
        )}
        {dayPassError && (
          <p className={formStyles.limitError} role="alert">
            {dayPassError}
          </p>
        )}
        {(passFirst || !showSignInPrompt) && !isFileSize ? (
          <div className={formStyles.limitOffer}>
            <PassFirstOffer
              surface="upload-limit-wall"
              lead={passFirst ? '120d' : '24h'}
              note={t('passFirst:afterPayRedrop')}
            >
              {showSignInPrompt ? (
                <>
                  <Link
                    to="/register?redirect=/upload"
                    onClick={() => {
                      saveFilenameForReattach(limitInfo?.filename ?? null);
                      track('paywall_upgrade_clicked', {
                        surface: 'upload-limit-wall',
                        plan: 'free_signup',
                      });
                    }}
                  >
                    {t('passFirst:freeSignup')}
                  </Link>
                  <Link
                    to="/login?redirect=/upload"
                    onClick={() => {
                      saveFilenameForReattach(limitInfo?.filename ?? null);
                      track('paywall_upgrade_clicked', {
                        surface: 'upload-limit-wall',
                        plan: 'sign_in',
                      });
                    }}
                  >
                    {t('passFirst:signIn')}
                  </Link>
                </>
              ) : (
                <Link to="/limit?ref=upload-limit-wall">
                  {t('upload.limit.seePlans')}
                </Link>
              )}
              <button type="button" onClick={startOver}>
                {t('upload.form.tryDifferent')}
              </button>
            </PassFirstOffer>
          </div>
        ) : (
          <div className={formStyles.limitActions}>
            {showSignInPrompt ? (
              <Link
                to="/register?redirect=/upload"
                className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                onClick={() =>
                  saveFilenameForReattach(limitInfo?.filename ?? null)
                }
              >
                {t('accountx:limit.signUpFree')}
              </Link>
            ) : (
              <>
                <button
                  type="button"
                  className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                  onClick={handleDayPass}
                  disabled={dayPassPending}
                >
                  {dayPassPending
                    ? t('upload.limit.startingCheckout')
                    : t('upload.limit.getDayPass', {
                        price: passPrices['24h'],
                      })}
                </button>
                <Link
                  to="/limit?ref=upload-limit-wall"
                  className={`${sharedStyles.btnSecondary} ${sharedStyles.btnInline}`}
                >
                  {t('upload.limit.seePlans')}
                </Link>
              </>
            )}
            <button
              type="button"
              className={formStyles.resetLink}
              onClick={startOver}
            >
              {t('upload.form.tryDifferent')}
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderPackagingState = () => (
    <div className={formStyles.stateContent}>
      <p className={formStyles.filename} data-hj-suppress>
        {folderName}
      </p>
      <p className={formStyles.statusHeading}>
        {t('upload.form.packingFolder')}
      </p>
      {renderActivityTrack()}
    </div>
  );

  // Folder-packaging failures happen before any server job exists, so the
  // status-page link and error chat the server error state offers would have
  // nothing to point at — this render keeps it to the sentence and a reset.
  const renderFolderErrorState = (kind: 'tooBig' | 'empty' | 'failed') => {
    const messageKey = {
      tooBig: 'upload.form.folderTooBig',
      empty: 'upload.form.folderEmpty',
      failed: 'upload.form.folderFailed',
    }[kind];
    return (
      <div className={formStyles.stateContent}>
        <WarningIcon className={formStyles.iconError} />
        <p className={formStyles.errorBody}>{t(messageKey)}</p>
        <button
          type="button"
          className={formStyles.actionButton}
          onClick={() => {
            setFolderError(null);
            resetForm();
          }}
        >
          {t('upload.form.tryDifferent')}
        </button>
      </div>
    );
  };

  // The browser refuses to read the picked file (saved again, moved or deleted
  // since the pick), or the pick is a 0-byte cloud placeholder, so a same-file
  // retry can never succeed: the only way out is a fresh pick.
  const renderUnreadableFileState = () => (
    <div className={formStyles.stateContent}>
      <WarningIcon className={formStyles.iconError} />
      <p className={formStyles.errorTitle}>
        {unreadableFile?.size === 0
          ? t('upload.form.emptyFileTitle')
          : t('upload.form.unreadableFileTitle')}
      </p>
      <p className={formStyles.errorBody}>
        {unreadableFile?.size === 0
          ? t('upload.form.emptyFileBody')
          : t('upload.form.unreadableFileBody')}
      </p>
      <button
        type="button"
        className={formStyles.actionButton}
        onClick={startOver}
      >
        {t('upload.form.unreadableChooseAgain')}
      </button>
    </div>
  );

  // A dropped upload never created a server job, so the status link and
  // "Talk it through" chat the full error state offers point at nothing —
  // this render keeps it to size-aware copy, a same-file retry, and a reset.
  const renderNetworkErrorState = () => {
    const large = isLargeUpload(networkRetryFiles?.[0]?.size ?? null);
    return (
      <div className={formStyles.stateContent}>
        <WarningIcon className={formStyles.iconError} />
        <p className={formStyles.errorTitle}>
          {large
            ? t('upload.form.networkErrorLargeTitle')
            : t('upload.form.networkErrorSmallTitle')}
        </p>
        <p className={formStyles.errorBody}>
          {large
            ? t('upload.form.networkErrorLargeBody')
            : t('upload.form.networkErrorSmallBody')}
        </p>
        {switchLineShown ? (
          renderSignInChanged()
        ) : (
          <>
            <button
              type="button"
              className={formStyles.actionButton}
              disabled={resendPending}
              aria-busy={resendTapped === 'tryAgain'}
              onClick={handleNetworkRetry}
            >
              {resendLabel('tryAgain', t('upload.form.tryAgain'))}
            </button>
            {renderClaudeResendHeld()}
            <button
              type="button"
              className={formStyles.resetLink}
              onClick={startOver}
            >
              {t('upload.form.networkChooseDifferent')}
            </button>
          </>
        )}
      </div>
    );
  };

  // A finished deck goes to the tools that open decks, with the same file, so
  // the person never picks it twice.
  const handOffDeck = (to: string, tool: 'print' | 'csv') => {
    const file = rescueFiles[0];
    track('apkg_upload_handoff_clicked', { to: tool });
    if (tool === 'print') track('apkg_print_cta_clicked');
    navigate(
      to,
      file == null ? undefined : { state: { [HANDOFF_FILE_STATE_KEY]: file } }
    );
  };

  const renderSenderUnknownState = () => (
    <div className={formStyles.stateContent}>
      <WarningIcon className={formStyles.iconWarning} />
      {renderChooseFileAgain('upload.form.senderUnknown', false)}
    </div>
  );

  const renderErrorState = () => {
    if (ownerChanged) {
      return (
        <div className={formStyles.stateContent}>
          <WarningIcon className={formStyles.iconWarning} />
          {renderSignInChanged()}
        </div>
      );
    }
    const isExistingApkg =
      localError != null && /already an Anki deck/i.test(localError.message);
    if (isExistingApkg) {
      return (
        <div className={formStyles.stateContent}>
          <p className={formStyles.apkgRedirectHeading}>
            {t('upload.form.apkgRejectHeading')}
          </p>
          <p className={formStyles.apkgRedirectIntro}>
            {t('upload.form.apkgHandoffBody')}
          </p>
          <div className={formStyles.apkgRedirectActions}>
            <button
              type="button"
              className={formStyles.apkgRedirectPrimary}
              onClick={() => handOffDeck('/print/', 'print')}
            >
              {t('upload.form.apkgHandoffPrint')}
            </button>
            <button
              type="button"
              className={formStyles.apkgRedirectSecondary}
              onClick={() => handOffDeck('/convert/apkg-to-csv/', 'csv')}
            >
              {t('upload.form.apkgHandoffCsv')}
            </button>
          </div>
          <p className={formStyles.apkgRedirectFootnote}>
            <button
              type="button"
              className={formStyles.apkgRedirectFootnoteLink}
              onClick={(event) => {
                event.preventDefault();
                resetForm();
                fileInputRef.current?.click();
              }}
            >
              {t('upload.form.apkgRejectPrimary')}
            </button>
          </p>
        </div>
      );
    }
    const classified = localError
      ? classifyUploadError(localError)
      : {
          title: t('upload.form.readErrorTitle'),
          detail: t('upload.form.readErrorDetail'),
        };
    if (
      localError?.code === 'too_large' &&
      oversizedRefusal?.error === localError
    ) {
      classified.detail = t(oversizedUploadStepKey(oversizedRefusal.fileName));
    }
    const errorText = classified.detail
      ? `${classified.title} ${classified.detail}`
      : classified.title;
    return (
      <div className={formStyles.stateContent}>
        <WarningIcon className={formStyles.iconError} />
        <p className={formStyles.errorTitle}>{t('upload.form.errorTitle')}</p>
        <p className={formStyles.errorBody}>
          <UploadErrorDetail code={localError?.code} text={errorText} />
        </p>
        {isTooLargeUploadCode(localError?.code) && (
          <IosAppLink placement="upload_too_large" copy="tooLarge" />
        )}
        <p className={formStyles.statusLink}>
          {t('conversionResult.checkStatusPrefix')}
          <Link to="/status">{t('conversionResult.checkStatus')}</Link>
        </p>
        <button
          type="button"
          className={formStyles.actionButton}
          onClick={startOver}
        >
          {t('upload.form.tryAgain')}
        </button>
      </div>
    );
  };

  const renderIdleNotes = () => (
    <>
      {showAnonCapHint && (
        <span className={formStyles.finePrint}>
          {t('upload.dropzone.anonCapHint', {
            cap: ANONYMOUS_CARD_CAP,
            monthly: FREE_MONTHLY_CARDS,
          })}
        </span>
      )}
      {sample && (
        <div className={formStyles.sampleRow}>
          <span className={formStyles.sampleLead}>
            {t('home.hero.sampleLead')}
          </span>
          <button
            type="button"
            className={formStyles.sampleButton}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void handleTrySample();
            }}
          >
            {t('home.hero.sampleButton')}
          </button>
        </div>
      )}
      <span className={formStyles.finePrint}>
        {t('upload.page.filesDeleted')}
      </span>
    </>
  );

  const renderIdleState = () => (
    <div className={`${formStyles.stateContent} ${formStyles.idleContent}`}>
      <span className={formStyles.iconTile} aria-hidden="true">
        <UploadCloudIcon className={formStyles.icon} />
      </span>
      <span
        id={dropzoneIds.prompt}
        className={`${formStyles.dropText} ${formStyles.pointerOnly}`}
        data-reserve-idle={t('upload.dropzone.dropIdle')}
        data-reserve-active={t('upload.dropzone.dropActive')}
      >
        {dropHover
          ? t('upload.dropzone.dropActive')
          : t('upload.dropzone.dropIdle')}
      </span>
      <div
        className={`${formStyles.idleDetails} ${dropHover ? formStyles.idleDetailsDragging : ''}`}
      >
        <span
          id={dropzoneIds.or}
          className={`${formStyles.dropHint} ${formStyles.pointerOnly}`}
        >
          {t('upload.dropzone.or')}
        </span>
        <span
          id={dropzoneIds.choose}
          className={`${formStyles.chooseButton} ${formStyles.touchChoose}`}
        >
          {t('upload.dropzone.chooseFiles')}
        </span>
        <span id={dropzoneIds.formats} className={formStyles.formatsLine}>
          {t('upload.dropzone.formats')}
        </span>
        {inlineZone ? null : renderIdleNotes()}
      </div>
      {idleDropZoneShown &&
      inlineZone &&
      idleNotesTarget != null &&
      showLocalPanel &&
      !gateVisible
        ? createPortal(
            <div className={formStyles.idleNotes}>{renderIdleNotes()}</div>,
            idleNotesTarget
          )
        : null}
    </div>
  );

  const unlockPendingRef = useRef(false);
  const handleUnlock = async () => {
    if (!lockedPdfInfo || unlockPendingRef.current) return;

    const credential = pdfCredential.trim();
    if (!credential) return;
    if (rescueFilesOwner === undefined) {
      holdForUnknownSender();
      return;
    }
    if (lockedPdfInfo.file.size > PDF_UNLOCK_MAX_BYTES) {
      setLockedPdfInfo(null);
      setOversizedRefusal({
        error: FILE_TOO_LARGE,
        fileName: lockedPdfInfo.file.name,
      });
      setLocalError(FILE_TOO_LARGE);
      setZoneState('error');
      return;
    }

    unlockPendingRef.current = true;
    const agreedProvider = aiProviderId;
    setZoneState('converting');
    setPdfUnlockError(null);

    try {
      if (aiProviderSaving()) await aiProviderSaveSettled();
      const formData = new FormData();
      formData.append('file', lockedPdfInfo.file, lockedPdfInfo.filename);
      formData.append('credential', credential);
      appendSavedCardSettings(formData);
      formData.set(KEPT_OWNER_FIELD, senderField(rescueFilesOwner));
      formData.set(AGREED_AI_PROVIDER_FIELD, agreedProvider);

      const passToken = getStoredPassToken();
      const request = await globalThis.fetch(
        '/api/upload/retry-with-credential',
        {
          method: 'post',
          headers: passToken == null ? {} : { 'X-Pass-Token': passToken },
          body: formData,
        }
      );

      if (leaveViaRedirect(request)) {
        return;
      }
      if (request.status === 200) {
        setLockedPdfInfo(null);
        forgetKeptFiles();
        await applyConversionSuccess(request, conversionSuccessHandlers);
        return;
      }
      if (await unlockCannotContinue(request)) {
        const failure = await extractErrorMessage(request);
        setLockedPdfInfo(null);
        setLocalError(failure);
        setZoneState(zoneStateForUploadError(failure));
        readAccountAfterRefusal(failure.code);
        return;
      }

      if (request.status === 429) {
        setPdfUnlockError((await extractErrorMessage(request)).message);
        setZoneState('lockedPdf');
        return;
      }

      const newAttemptCount = pdfAttemptCount + 1;
      setPdfAttemptCount(newAttemptCount);
      setPdfUnlockError(t('upload.form.unlockFailed'));
      setZoneState('lockedPdf');
    } catch (error) {
      setPdfUnlockError(toFriendlyThrownError(error).message);
      setZoneState('lockedPdf');
    } finally {
      unlockPendingRef.current = false;
    }
  };

  const renderLockedPdfState = () => (
    <div className={formStyles.stateContent}>
      <span className={formStyles.lockedIcon} aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          width="40"
          height="40"
        >
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      </span>
      <div className={formStyles.lockedBadge}>
        {t('upload.form.lockedBadge')}
      </div>
      <p className={formStyles.lockedFilename} data-hj-suppress>
        {lockedPdfInfo?.filename}
      </p>
      <p className={formStyles.lockedHeadline}>
        {t('upload.form.lockedHeadline')}
      </p>
      <div className={formStyles.lockedInputRow}>
        <input
          type="password"
          className={formStyles.lockedInput}
          placeholder={t('upload.form.passwordPlaceholder')}
          value={pdfCredential}
          autoFocus
          onChange={(e) => setPdfCredential(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeComposing(e)) handleUnlock();
          }}
          aria-label={t('upload.form.pdfPasswordAria')}
        />
        <button
          type="button"
          className={formStyles.lockedUnlockButton}
          onClick={handleUnlock}
          disabled={!pdfCredential.trim()}
        >
          {t('upload.form.unlock')}
        </button>
      </div>
      {pdfUnlockError && (
        <p className={formStyles.lockedError} role="alert">
          {pdfUnlockError}
        </p>
      )}
      {pdfAttemptCount >= 3 && (
        <p className={formStyles.lockedHint}>{t('upload.form.lockedHint')}</p>
      )}
      <button
        type="button"
        className={formStyles.resetLink}
        onClick={startOver}
      >
        {t('upload.form.skipFile')}
      </button>
    </div>
  );

  const renderHeldForSignupState = () =>
    heldDeck == null ? null : (
      <div className={formStyles.stateContent}>
        <AnonymousPartialGate held={heldDeck} />
      </div>
    );

  const renderAiPreviewGateState = () => {
    if (aiPreviewCards == null) return null;
    if (switchLineShown) {
      return (
        <div className={formStyles.stateContent}>{renderSignInChanged()}</div>
      );
    }
    return (
      <div className={formStyles.stateContent}>
        <AiPreviewGate
          cards={aiPreviewCards}
          busy={resendPending}
          onContinueWithoutAi={handleContinueWithoutAi}
        />
      </div>
    );
  };

  const renderClaimingHeldState = () => (
    <div className={formStyles.stateContent}>
      <p className={formStyles.successPrimary}>
        {t('anonymousPartial:preparing')}
      </p>
    </div>
  );

  const renderHeldReadyState = () => (
    <div className={`${formStyles.stateContent} ${formStyles.resultContent}`}>
      <p className={formStyles.readyStatus}>
        <CheckCircleIcon className={formStyles.readyIcon} />
        {t('upload.form.deckReady')}
      </p>
      {deckTitle(deckName) !== '' && (
        <DeckHeading className={formStyles.deckTitle} data-hj-suppress>
          {deckTitle(deckName)}
        </DeckHeading>
      )}
      {cardCount != null && (
        <ConversionResult variant="success" count={cardCount} />
      )}
      <p className={formStyles.successSecondary}>
        {planClaim
          ? t('monthlyPartial:readyBody')
          : t('anonymousPartial:readyBody')}
      </p>
      {planClaim && alsoClaimed > 0 && (
        <p className={formStyles.successSecondary}>
          {t('monthlyPartial:alsoClaimed', { count: alsoClaimed })}
        </p>
      )}
      {cardsLeftOut > 0 && (
        <div className={formStyles.warningInline}>
          <EmptyBackNotice count={cardsLeftOut} source="leftOut" />
        </div>
      )}
      {downloadLink && (
        <a
          href={downloadLink}
          download={getDownloadFileName(deckName || 'Untitled')}
          className={formStyles.downloadButton}
          onClick={() => {
            fireAnalyticsEvent('deck_downloaded');
            track('deck_downloaded', { source: 'held_claim' });
          }}
        >
          <DownloadIcon className={formStyles.buttonIcon} />
          {t('upload.form.downloadDeck')}
        </a>
      )}
      {claimPreview?.cutAt === 'month' && cardCount != null && (
        <MonthlyLimitPartialOffer
          delivered={cardCount}
          heldBack={claimPreview.heldBack}
          saved={claimPreview.saved}
          deckCardCap={claimPreview.deckCardCap}
        />
      )}
      {claimPreview?.cutAt === 'preview' && cardCount != null && (
        <PassFirstOffer
          surface="held-preview"
          headline={t('passFirst:readyShown', {
            total: cardCount + claimPreview.heldBack,
            shown: cardCount,
          })}
          body={
            claimPreview.saved
              ? t('passFirst:previewSaved', {
                  shown: cardCount,
                  total: cardCount + claimPreview.heldBack,
                })
              : t('passFirst:previewNotSaved', {
                  shown: cardCount,
                  total: cardCount + claimPreview.heldBack,
                })
          }
        />
      )}
    </div>
  );

  const renderHeldExpiredState = () => (
    <div className={formStyles.stateContent}>
      <span className={formStyles.lockedIcon} aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          width="40"
          height="40"
        >
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      </span>
      <p className={formStyles.successPrimary}>
        {t('anonymousPartial:expiredHeadline')}
      </p>
      <p className={formStyles.successSecondary}>
        {isPaying
          ? t('monthlyPartial:expiredBody')
          : t('anonymousPartial:expiredBody')}
      </p>
      <button
        type="button"
        className={sharedStyles.btnSecondary}
        onClick={startOver}
      >
        {t('anonymousPartial:expiredCta')}
      </button>
    </div>
  );

  const renderLockedState = () => {
    const used = cardUsage?.cards_used ?? 0;
    const limit = cardUsage?.cards_limit ?? 100;
    const resetsOn = formatCardReset(
      cardReset,
      i18n.resolvedLanguage ?? i18n.language
    );
    return (
      <div className={formStyles.limitContent}>
        <PastDueNotice surface="upload_limit_wall" />
        <span className={formStyles.lockedIcon} aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            width="28"
            height="28"
          >
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </span>
        <p className={formStyles.limitTitle}>
          {t('upload.limit.allCardsUsed', { limit })}
        </p>
        <p className={formStyles.limitDescription}>
          {t('upload.limit.usage', { used, limit, resetsOn })}
        </p>
        <div className={formStyles.limitOffer}>
          <PassFirstOffer
            surface="upload-limit-wall"
            lead={passFirst ? '120d' : '24h'}
            note={t('accountx:limit.payOnce')}
          >
            <Link to="/limit?ref=upload-limit-wall">
              {t('upload.limit.seePlans')}
            </Link>
          </PassFirstOffer>
        </div>
      </div>
    );
  };

  const handlePdfChoice = (mode: PdfFallbackMode, remember: boolean) => {
    const source = lastFormDataRef.current;
    if (rescueFiles.length === 0 || source == null) return;
    const next = new FormData();
    for (const [key, value] of source.entries()) next.append(key, value);
    const carriesFiles = next
      .getAll('pakker')
      .some((entry) => entry instanceof File && entry.name !== '');
    if (!carriesFiles) {
      next.delete('pakker');
      for (const file of rescueFiles) next.append('pakker', file, file.name);
    }
    next.set(PDF_FALLBACK_OPTION, mode);
    // An answer to the question a Claude resend raised is still that resend.
    const answersClaudeResend =
      CLAUDE_RESENDS.has(source) && consentStillHolds(aiConsentOnPage());
    const files = rescueFiles;
    const reason = pdfChoice?.reason ?? 'no_text';
    void resendKeptFiles(
      `pdf:${mode}`,
      (consent) => {
        dropConsentForPreviousProvider(next, consent);
        if (answersClaudeResend && consentStillHolds(consent)) {
          CLAUDE_RESENDS.add(next);
        }
        if (remember) rememberPdfFallback(mode);
        track('pdf_fallback_chosen', { mode, reason, remembered: remember });
        setPdfChoice(null);
        return { formData: next, files, isRetry: false };
      },
      answersClaudeResend ? 'hold' : 'send'
    );
  };

  const handlePdfLayoutSwitch = (mode: PdfFallbackMode) => {
    const files = rescueFiles;
    if (files.length === 0) return;
    void resendKeptFiles(
      `pdfSwitch:${mode}`,
      () => {
        track('pdf_fallback_switched', { mode });
        const formData = new FormData();
        for (const file of files) {
          formData.append('pakker', file, file.name);
        }
        appendSavedCardSettings(formData);
        formData.set(PDF_FALLBACK_OPTION, mode);
        // The deck on screen came from the page images; never spend AI on it.
        applyAnonymousAiFlag(formData, false);
        PDF_LAYOUT_PICKS.add(formData);
        setLocalError(null);
        setZoneState('converting');
        setProgressWidth(10);
        setShowFallback(false);
        return { formData, files, isRetry: false };
      },
      'send'
    );
  };

  const renderPdfLayoutSwitch = (made: PdfFallbackMode) => {
    const other = OTHER_PDF_LAYOUT.get(made) ?? 'single';
    const tapped = `pdfSwitch:${other}`;
    return (
      <button
        type="button"
        className={formStyles.resetLink}
        disabled={resendPending}
        aria-busy={resendTapped === tapped}
        onClick={() => handlePdfLayoutSwitch(other)}
      >
        {resendLabel(
          tapped,
          t(
            other === 'single'
              ? 'upload.form.pdfFallbackSwitchToSingle'
              : 'upload.form.pdfFallbackSwitchToPairs'
          )
        )}
      </button>
    );
  };

  const handleForgetPdfFallback = () => {
    forgetPdfFallback();
    track('pdf_fallback_forgotten');
    setPdfFallbackMode(null);
  };

  const [rememberPdfChoice, setRememberPdfChoice] = useState(false);

  const openWordLayoutChoice = (
    prompt: WordLayoutPrompt,
    made: WordLayoutRule
  ) => {
    track('word_layout_switch_opened', { layout: made });
    setWordLayoutGuessedFrom(null);
    setWordChoiceFromDeck(true);
    setWordChoice(prompt);
    setZoneState('chooseWordLayout');
  };

  const wordLayoutResend = (
    tapped: string,
    answer: (next: FormData) => void,
    afterSend: () => void
  ) => {
    const source = lastFormDataRef.current;
    if (rescueFiles.length !== 1 || source == null) return;
    const files = rescueFiles;
    void resendKeptFiles(
      tapped,
      (consent) => {
        const next = withFilesAgain(source, files);
        dropConsentForPreviousProvider(next, consent);
        next.delete(ASK_WORD_LAYOUT_FIELD);
        next.delete(WORD_LAYOUT_PICK_FIELD);
        answer(next);
        afterSend();
        setWordChoice(null);
        return { formData: next, files, isRetry: false };
      },
      'send'
    );
  };

  const rememberedWordLayout = useRef<object | null>(null);
  useEffect(() => {
    if (
      zoneState !== 'success' ||
      downloadRecovered ||
      blankBackCount > 0 ||
      wordLayoutMade?.remembered !== true ||
      rememberedWordLayout.current === wordLayoutMade
    ) {
      return;
    }
    rememberedWordLayout.current = wordLayoutMade;
    void saveWordLayoutPreference(wordLayoutMade.layout);
  }, [zoneState, downloadRecovered, blankBackCount, wordLayoutMade]);

  const handleWordLayoutMake = (pick: WordLayoutPick, remember: boolean) => {
    if (pick === 'claude') {
      if (rescueFiles.length !== 1) return;
      rerunWithAi(rescueFiles, 'wordLayout:claude', () => {
        setWordChoice(null);
        setWordLayoutMade(null);
      });
      return;
    }
    wordLayoutResend(
      `wordLayout:${pick}`,
      (next) => next.set(WORD_LAYOUT_PICK_FIELD, pick),
      () => setWordLayoutMade({ layout: pick, remembered: remember })
    );
  };

  const handleWordLayoutAsIs = () => {
    wordLayoutResend(
      'wordLayout:asIs',
      (next) => next.set(WORD_LAYOUT_OPTION, WORD_LAYOUT_AS_IS),
      () => setWordLayoutMade(null)
    );
  };

  const wordLayoutCredits = useAiCredits(
    zoneState === 'chooseWordLayout' && isAuthenticated && !isPaying
  );
  const wordLayoutClaudeOffered =
    isAuthenticated &&
    rescueFiles.length === 1 &&
    (isPaying ||
      wordLayoutCredits?.boughtCreditsPayUploads === true ||
      giftUsable);
  const wordLayoutPlan = (): 'anon' | 'free' | 'paying' => {
    if (!isAuthenticated) return 'anon';
    return isPaying ? 'paying' : 'free';
  };

  const renderWordLayoutNoFitOffer = () => {
    if (wordLayoutClaudeOffered) {
      return (
        <div className={formStyles.aiRescueActions}>
          <p className={formStyles.rescueLead}>
            {t('upload.form.aiRescueLead')}
          </p>
          <button
            type="button"
            className={formStyles.aiRescueButton}
            disabled={resendPending}
            onClick={() => handleWordLayoutMake('claude', false)}
          >
            {t(wordLayoutLabelKey('claude'))}
          </button>
        </div>
      );
    }
    return (
      <div className={formStyles.aiRescueActions}>
        <p className={formStyles.rescueLead}>{t('upload.form.aiRescueLead')}</p>
        <Link
          to="/pricing/"
          className={formStyles.aiRescueButton}
          onClick={() =>
            track('upload_ai_rescue_clicked', { state: wordLayoutPlan() })
          }
        >
          {t('upload.form.aiRescueUpgrade')}
        </Link>
      </div>
    );
  };

  const renderWordLayoutState = () => {
    if (wordChoice == null) return null;
    if (switchLineShown) {
      return (
        <div className={formStyles.stateContent}>{renderSignInChanged()}</div>
      );
    }
    return (
      <>
        <WordLayoutPicker
          icon={<WarningIcon className={formStyles.iconWarning} />}
          filename={rescueFiles[0]?.name ?? currentFilename()}
          prompt={wordChoice}
          plan={wordLayoutPlan()}
          claudeOffered={wordLayoutClaudeOffered}
          aiProviderName={aiProviderCompany(userLocals?.aiProviders?.chosen)}
          aiProviders={isAuthenticated ? userLocals?.aiProviders : null}
          canRemember={isAuthenticated}
          reopenedFromDeck={wordChoiceFromDeck}
          uploadAiOn={aiOn}
          busy={resendPending}
          onPick={(pick) => {
            if (pick === 'claude' && claudeResendHeld === 'companyChanged') {
              setClaudeResendHeld(null);
            }
          }}
          onMake={handleWordLayoutMake}
          onKeepAsIs={handleWordLayoutAsIs}
          onDifferentFile={startOver}
          noFitOffer={renderWordLayoutNoFitOffer()}
        />
        {renderClaudeResendHeld(
          wordChoice.layouts.length > 0
            ? 'upload.form.claudeResendChooseAgain'
            : undefined
        )}
      </>
    );
  };

  const pdfChoiceCopy =
    PDF_CHOICE_COPY.get(pdfChoice?.reason ?? 'no_text') ??
    NO_TEXT_PDF_CHOICE_COPY;

  const renderPdfChoiceState = () => {
    return (
      <div className={formStyles.stateContent}>
        <WarningIcon className={formStyles.iconWarning} />
        <p className={formStyles.emptyTitle}>{t(pdfChoiceCopy.title)}</p>
        <p className={formStyles.emptyBody}>{t(pdfChoiceCopy.body)}</p>
        {switchLineShown ? (
          renderSignInChanged()
        ) : (
          <div className={formStyles.emptyActions}>
            <button
              type="button"
              className={formStyles.actionButton}
              disabled={resendPending}
              aria-busy={resendTapped === 'pdf:pairs'}
              onClick={() => handlePdfChoice('pairs', rememberPdfChoice)}
            >
              {resendLabel('pdf:pairs', t('upload.form.pdfChoicePairs'))}
            </button>
            <p className={formStyles.emptyBody}>
              {t('upload.form.pdfChoicePairsHint')}
            </p>
            <button
              type="button"
              className={formStyles.actionButton}
              disabled={resendPending}
              aria-busy={resendTapped === 'pdf:single'}
              onClick={() => handlePdfChoice('single', rememberPdfChoice)}
            >
              {resendLabel('pdf:single', t('upload.form.pdfChoiceSingle'))}
            </button>
            <p className={formStyles.emptyBody}>
              {t('upload.form.pdfChoiceSingleHint')}
            </p>
            {isAuthenticated && isPaying && rescueFiles.length === 1 && (
              <button
                type="button"
                className={formStyles.actionButton}
                disabled={resendPending}
                aria-busy={resendTapped === 'pdfAi'}
                onClick={() => handleAiRescue('pdfAi')}
              >
                {resendLabel('pdfAi', t('upload.form.aiRescueMake'))}
              </button>
            )}
            {renderClaudeResendHeld()}
            <label className={formStyles.emptyBody}>
              <input
                type="checkbox"
                checked={rememberPdfChoice}
                onChange={(event) => setRememberPdfChoice(event.target.checked)}
              />{' '}
              {t('upload.form.pdfChoiceRemember')}
            </label>
            <button
              type="button"
              className={formStyles.resetLink}
              onClick={startOver}
            >
              {t('upload.form.tryDifferent')}
            </button>
          </div>
        )}
      </div>
    );
  };

  // The photos ride along to Photo to Deck, taken out of the zip here, so the
  // person does not unzip and pick them again. Nothing is sent to AI until
  // they press Make cards there.
  const [handingOffPhotos, setHandingOffPhotos] = useState(false);
  const handOffPhotos = async () => {
    if (handingOffPhotos) return;
    setHandingOffPhotos(true);
    let handoff: UploadPhotos = { photos: [], skipped: 0 };
    try {
      handoff = await photosFromUpload(rescueFiles);
    } catch {
      // An unreadable zip still opens Photo to Deck, empty.
    }
    track('image_only_photo_deck_clicked', {
      context: 'signed_in',
      photos: handoff.photos.length,
    });
    navigate('/photo-to-deck', {
      state: {
        [HANDOFF_PHOTOS_STATE_KEY]: handoff.photos,
        [HANDOFF_SKIPPED_STATE_KEY]: handoff.skipped,
      },
    });
  };

  const renderImageOnlyState = () => (
    <div className={formStyles.stateContent}>
      <WarningIcon className={formStyles.iconWarning} />
      <p className={formStyles.emptyTitle}>{t('upload.form.imagesTitle')}</p>
      <p className={formStyles.emptyBody}>{t('upload.form.imagesBody')}</p>
      <SessionCta
        signedIn={null}
        signedOut={
          <>
            {/\.zip$/i.test(currentFilename()) && (
              <p className={formStyles.emptyBody}>
                {t('upload.form.imagesUnzip')}
              </p>
            )}
            <p className={formStyles.emptyBody}>
              {t('upload.form.imagesBodyAccount')}
            </p>
          </>
        }
        pending={null}
      />
      <div className={formStyles.emptyActions}>
        <SessionCta
          signedIn={
            <button
              type="button"
              className={formStyles.actionButton}
              onClick={handOffPhotos}
              disabled={handingOffPhotos}
              aria-busy={handingOffPhotos}
            >
              {t('upload.form.tryPhotoToDeck')}
            </button>
          }
          signedOut={
            <Link
              to="/register?redirect=/photo-to-deck"
              className={formStyles.actionButton}
              onClick={() =>
                track('image_only_photo_deck_clicked', {
                  context: 'anonymous',
                })
              }
            >
              {t('upload.form.imagesCreateAccount')}
            </Link>
          }
          pending={
            <Link
              to="/photo-to-deck"
              className={formStyles.actionButton}
              onClick={() =>
                track('image_only_photo_deck_clicked', { context: 'unknown' })
              }
            >
              {t('upload.form.tryPhotoToDeck')}
            </Link>
          }
        />
        <button
          type="button"
          className={formStyles.resetLink}
          onClick={startOver}
        >
          {t('upload.form.tryDifferent')}
        </button>
      </div>
    </div>
  );

  const renderZoneContent = () => {
    if (isUploadLocked && zoneState === 'idle') return renderLockedState();
    if (validation && zoneState === 'idle') return renderValidationState();
    if (zoneState === 'converting') return renderConvertingState();
    if (zoneState === 'choosePdfMode') return renderPdfChoiceState();
    if (zoneState === 'chooseWordLayout') return renderWordLayoutState();
    if (zoneState === 'success') return renderSuccessState();
    if (zoneState === 'multiDeck') return renderMultiDeckState();
    if (zoneState === 'emptyDeck') return renderEmptyDeckState();
    if (zoneState === 'imageOnly') return renderImageOnlyState();
    if (zoneState === 'limitReached' && limitInfo) return renderLimitState();
    if (zoneState === 'lockedPdf') return renderLockedPdfState();
    if (zoneState === 'heldForSignup') return null;
    if (zoneState === 'aiPreviewGate') return null;
    if (zoneState === 'claimingHeld') return renderClaimingHeldState();
    if (zoneState === 'heldReady') return renderHeldReadyState();
    if (zoneState === 'heldExpired') return renderHeldExpiredState();
    if (zoneState === 'packaging') return renderPackagingState();
    if (zoneState === 'error' && senderUnknown) {
      return renderSenderUnknownState();
    }
    if (zoneState === 'error' && folderError != null) {
      return renderFolderErrorState(folderError);
    }
    if (zoneState === 'error' && unreadableFile != null) {
      return renderUnreadableFileState();
    }
    if (networkErrorOnScreen) {
      return renderNetworkErrorState();
    }
    if (zoneState === 'error') return renderErrorState();
    return renderIdleState();
  };

  const showChips = idleDropZoneShown;
  const cloudSourceShown = isDropboxConfigured || isGoogleDriveConfigured;
  const aiPreviewVisible =
    zoneState === 'aiPreviewGate' && aiPreviewCards != null;
  const gateVisible =
    (zoneState === 'heldForSignup' && heldDeck != null) || aiPreviewVisible;
  const showDropboxPanel = showChips && source === 'dropbox';
  const showGoogleDrivePanel = showChips && source === 'google_drive';
  const showLocalPanel = !showChips || source === 'local';

  const wordLayoutLiveStatusKey = (): string => {
    if (wordChoice != null && wordChoice.layouts.length === 0) {
      return 'wordLayout:noFitTitle';
    }
    return wordChoiceFromDeck
      ? 'wordLayout:switchLiveStatus'
      : 'wordLayout:liveStatus';
  };

  const staticLiveStatusKeys: Partial<Record<ZoneState, string>> = {
    packaging: 'upload.form.packingFolder',
    converting: 'upload.form.liveConverting',
    emptyDeck: 'upload.form.liveEmptyDeck',
    imageOnly: 'upload.form.liveImageOnly',
    choosePdfMode: pdfChoiceCopy.title,
    chooseWordLayout: wordLayoutLiveStatusKey(),
    error: 'upload.form.liveError',
    lockedPdf: 'upload.form.liveLockedPdf',
    claimingHeld: 'anonymousPartial:preparing',
  };

  const deckReadyLiveStatus = (): string =>
    cardCount == null
      ? t('upload.form.liveDeckReady')
      : t('upload.form.liveDeckReadyCount', { count: cardCount });

  const uploadLiveStatus = (sending: UploadProgressView): string => {
    if (sending.stalled) return t('upload.form.uploadStalled');
    if (sending.tooSlowToFinish) {
      return t('upload.form.uploadTooSlow', {
        minutes: UPLOAD_TIME_LIMIT_SECONDS / 60,
      });
    }
    return t('upload.form.uploading', { percent: sending.announcedPercent });
  };

  const screenLiveStatus = (): string => {
    if (zoneState === 'converting' && uploadProgress.view != null) {
      return uploadLiveStatus(uploadProgress.view);
    }
    if (zoneState === 'idle' && uploadCancelled) {
      return t('upload.form.uploadCancelled');
    }
    if (zoneState === 'converting' && progressSlow) {
      return t('upload.form.makingDeckSlow');
    }
    const staticKey = staticLiveStatusKeys[zoneState];
    if (staticKey != null) return t(staticKey);
    if (zoneState === 'limitReached' && limitInfo) {
      return limitWallCopy().title;
    }
    if (zoneState === 'success' || zoneState === 'heldReady') {
      return deckReadyLiveStatus();
    }
    if (zoneState === 'multiDeck') {
      return t('upload.form.decksReady', {
        count: batchResult?.deckCount ?? 0,
      });
    }
    if (
      zoneState === 'heldForSignup' &&
      heldDeck != null &&
      isHeldDeckCookieLost(heldDeck)
    ) {
      return `${t('anonymousPartial:gateHeadlineAll', {
        total: heldDeck.totalCards,
      })}. ${t('anonymousPartial:gateCookieLost')} ${t(
        'passFirst:afterPayRedropTotal',
        { total: heldDeck.totalCards }
      )}`;
    }
    if (
      zoneState === 'heldForSignup' &&
      heldDeck?.passFirstArm === 'pass_first'
    ) {
      return `${t('passFirst:readyTotal', { total: heldDeck.totalCards })}. ${t(
        'passFirst:gateBody',
        { cap: ANONYMOUS_CARD_CAP }
      )}`;
    }
    if (zoneState === 'heldForSignup' && heldDeck != null) {
      return heldDeck.totalCards <= FREE_MONTHLY_CARDS
        ? t('anonymousPartial:gateLiveAll', { total: heldDeck.totalCards })
        : t('anonymousPartial:gateLiveOverMonth', {
            total: heldDeck.totalCards,
            monthly: FREE_MONTHLY_CARDS,
          });
    }
    if (zoneState === 'heldExpired') {
      const expiredBody = isPaying
        ? t('monthlyPartial:expiredBody')
        : t('anonymousPartial:expiredBody');
      return `${t('anonymousPartial:expiredHeadline')}. ${expiredBody}`;
    }
    return '';
  };

  const passReturnLine = resumingPreview
    ? resumeStatusLine(resumePhase, aiPreviewPending, t)
    : (passResumeNotice ?? '');

  const errorChatFilename = currentFilename();

  const renderLiveStatus = (): string => {
    if (resumingPreview) return '';
    if (guardrailVisible && validation) return validation.title;
    if (zoneState === 'error' && senderUnknown) {
      return t('upload.form.senderUnknown');
    }
    if (ownerChanged) return t(signInChangedKey());
    if (zoneState === 'idle' && !isUploadLocked && resumeClosedKey != null) {
      return t(resumeClosedKey);
    }
    const status = screenLiveStatus();
    if (!switchLineShown) return status;
    return joinLiveSentences(status, t(signInChangedKey()), i18n.language);
  };

  return (
    <>
      <p
        className={
          passReturnLine === '' ? sharedStyles.srOnly : formStyles.stateContent
        }
        role="status"
        aria-live="polite"
      >
        {passReturnLine}
      </p>
      {showSignInPrompt && zoneState === 'idle' && !sample && (
        <LastDeckOffer onShownChange={setLastDeckOnOffer} />
      )}
      {isAuthenticated && zoneState === 'idle' && !sample && (
        <LastDeckGoneNotice />
      )}
      {resumeOffer?.kind === 'continue' &&
        zoneState === 'idle' &&
        !isUploadLocked && (
          <div className={formStyles.resumeBanner} role="status">
            <p className={formStyles.resumeText} data-hj-suppress>
              {t('upload.form.resumeContinueBody', {
                filename: resumeOffer.upload.filename,
              })}
            </p>
            <div className={formStyles.resumeActions}>
              <button
                type="button"
                className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                onClick={() => void handleResumeContinue()}
              >
                {t('upload.form.resumeContinue')}
              </button>
              <button
                type="button"
                className={formStyles.resetLink}
                onClick={handleResumeDismiss}
              >
                {t('upload.form.resumeDismiss')}
              </button>
            </div>
          </div>
        )}
      {resumeClosedKey != null && zoneState === 'idle' && !isUploadLocked && (
        <div className={formStyles.resumeBanner}>
          <p className={formStyles.resumeText}>{t(resumeClosedKey)}</p>
          {resumeClosedKey === 'upload.form.signedOutSinceUpload' && (
            <div className={formStyles.resumeActions}>
              <Link
                to="/login?redirect=/upload"
                className={formStyles.resetLink}
              >
                {t('passFirst:signIn')}
              </Link>
            </div>
          )}
        </div>
      )}
      {resumeOffer?.kind === 'reattach' && zoneState === 'idle' && (
        <div className={formStyles.resumeBanner} role="status">
          <p className={formStyles.resumeText} data-hj-suppress>
            <span>{t('upload.page.reattachPrefix')} </span>
            <strong>{resumeOffer.filename}</strong>
            <span> {t('upload.page.reattachSuffix')}</span>
          </p>
        </div>
      )}
      {zoneState === 'idle' && !isUploadLocked && (
        <InAppBrowserNotice surface="upload" />
      )}
      {zoneState === 'heldForSignup' && heldDeck != null && (
        <div className={zoneClassName}>{renderHeldForSignupState()}</div>
      )}
      {aiPreviewVisible && (
        <div className={zoneClassName}>{renderAiPreviewGateState()}</div>
      )}
      <form encType="multipart/form-data" method="post" onSubmit={handleSubmit}>
        <output aria-live="polite" className={sharedStyles.srOnly}>
          {renderLiveStatus()}
        </output>
        <label
          htmlFor="pakker"
          id="upload-panel-local"
          translate="no"
          data-layout={idleDropZoneShown && inlineZone ? 'inline' : undefined}
          className={`${zoneClassName} ${showLocalPanel && !gateVisible ? '' : formStyles.panelHidden}`}
          aria-hidden={!showLocalPanel || gateVisible}
        >
          {renderZoneContent()}
          <input
            ref={fileInputRef}
            className={formStyles.fileInput}
            id="pakker"
            type="file"
            name="pakker"
            accept={getAcceptedContentTypes()}
            aria-labelledby={
              showChips
                ? `${dropzoneIds.prompt} ${dropzoneIds.or} ${dropzoneIds.choose}`
                : undefined
            }
            aria-describedby={showChips ? dropzoneIds.formats : undefined}
            required
            multiple
            disabled={isUploadLocked || gateVisible}
            onChange={() => {
              const files = fileInputRef.current?.files;
              if (!files) return;
              fileInputKindRef.current = 'choose';
              void validate(files).then((clean) => {
                if (clean) submitFiles();
              });
            }}
          />
        </label>
        {zoneState === 'emptyDeck' && (
          <div className={formStyles.inlineChatWrapper}>
            <button
              type="button"
              className={formStyles.inlineChatToggle}
              onClick={() => {
                setShowInlineChat((prev) => {
                  if (!prev) track('upload_empty_deck_chat_engaged');
                  return !prev;
                });
              }}
              aria-expanded={showInlineChat}
              aria-controls="empty-deck-chat-panel"
            >
              <i
                className={`${formStyles.inlineChatToggleChevron} ${showInlineChat ? formStyles.inlineChatToggleChevronOpen : ''}`}
                aria-hidden="true"
              >
                ›
              </i>
              {t('upload.form.askClaude')}
            </button>
            {showInlineChat && (
              <section
                id="empty-deck-chat-panel"
                className={formStyles.inlineChatBody}
                aria-label={t('upload.form.chatPanelAriaNoFile')}
              >
                <p className={formStyles.inlineChatContext}>
                  About{' '}
                  <span
                    className={formStyles.inlineChatFilename}
                    data-hj-suppress
                  >
                    {currentFilename() || 'your file'}
                  </span>
                </p>
                <ChatPanel
                  key={currentFilename()}
                  initialPrompt={getEmptyDeckChatPrompt(
                    driveMimeType,
                    currentFilename()
                  )}
                  cameFromUpload
                  uploadAiOn={aiOn}
                />
              </section>
            )}
          </div>
        )}
        {errorChatOffered && (
          <div className={formStyles.inlineChatWrapper}>
            <button
              type="button"
              className={formStyles.inlineChatToggle}
              onClick={() => {
                setShowErrorInlineChat((prev) => {
                  if (!prev) track('upload_error_chat_engaged');
                  return !prev;
                });
              }}
              aria-expanded={showErrorInlineChat}
              aria-controls="error-state-chat-panel"
            >
              <i
                className={`${formStyles.inlineChatToggleChevron} ${showErrorInlineChat ? formStyles.inlineChatToggleChevronOpen : ''}`}
                aria-hidden="true"
              >
                ›
              </i>
              {showErrorInlineChat
                ? t('upload.form.hideChat')
                : t('upload.form.talkItThrough')}
            </button>
            {showErrorInlineChat && (
              <section
                id="error-state-chat-panel"
                className={formStyles.inlineChatBody}
                aria-label={t('upload.form.chatPanelAriaNoFile')}
              >
                <p className={formStyles.inlineChatContext}>
                  <Trans
                    t={t}
                    i18nKey="upload.form.chatAbout"
                    components={{
                      file: (
                        <span
                          className={formStyles.inlineChatFilename}
                          data-hj-suppress
                        >
                          {errorChatFilename ||
                            t('upload.form.chatFileFallback')}
                        </span>
                      ),
                    }}
                  />
                </p>
                <ChatPanel
                  key={`error-${errorChatFilename}`}
                  initialPrompt={
                    errorChatFilename
                      ? t('upload.form.chatPrompt', {
                          filename: errorChatFilename,
                        })
                      : t('upload.form.chatPromptNoFile')
                  }
                  cameFromUpload
                  uploadAiOn={aiOn}
                />
              </section>
            )}
          </div>
        )}
        {showChips && (
          <div
            id="upload-panel-dropbox"
            className={`${zoneClassName} ${showDropboxPanel ? '' : formStyles.panelHidden}`}
            aria-hidden={!showDropboxPanel}
          >
            <div className={formStyles.stateContent}>
              <button
                type="button"
                className={formStyles.changeSourceLink}
                aria-label={t('upload.form.changeSourceAria')}
                onClick={() => handleSourceChange('local')}
              >
                <ArrowLeftIcon width={14} height={14} />
                {t('upload.form.changeSource')}
              </button>
              <DropboxIcon className={formStyles.dropboxIconLarge} />
              <span className={formStyles.dropText}>
                {t('upload.form.dropboxPrompt')}
              </span>
              <button
                type="button"
                className={formStyles.chooseButton}
                onClick={handleDropboxClick}
                disabled={dropboxPending}
                aria-label={t('upload.form.chooseFromDropbox')}
              >
                {dropboxPending
                  ? t('upload.form.openingDropbox')
                  : t('upload.form.chooseFromDropbox')}
              </button>
              <span className={formStyles.formatsLine}>
                {t('upload.dropzone.formatsCloud')}
              </span>
            </div>
          </div>
        )}
        {dropboxError && (
          <p className={formStyles.dropboxError} role="alert">
            {dropboxError}
          </p>
        )}
        {showChips && isGoogleDriveConfigured && (
          <div
            id="upload-panel-google-drive"
            className={`${zoneClassName} ${showGoogleDrivePanel ? '' : formStyles.panelHidden}`}
            aria-hidden={!showGoogleDrivePanel}
          >
            <div className={formStyles.stateContent}>
              <button
                type="button"
                className={formStyles.changeSourceLink}
                aria-label={t('upload.form.changeSourceAria')}
                onClick={() => handleSourceChange('local')}
              >
                <ArrowLeftIcon width={14} height={14} />
                {t('upload.form.changeSource')}
              </button>
              <GoogleDriveIcon className={formStyles.dropboxIconLarge} />
              <span className={formStyles.dropText}>
                {t('upload.form.drivePrompt')}
              </span>
              <span className={formStyles.shapeHint}>
                {t('upload.form.driveHint')}
              </span>
              <button
                ref={driveButtonRef}
                type="button"
                className={formStyles.chooseButton}
                onClick={handleGoogleDriveClick}
                disabled={drivePending}
                aria-label={t('upload.form.chooseFromDrive')}
              >
                {drivePending
                  ? t('upload.form.openingDrive')
                  : t('upload.form.chooseFromDrive')}
              </button>
              <span className={formStyles.formatsLine}>
                {t('upload.dropzone.formatsCloud')}
              </span>
            </div>
          </div>
        )}
        {driveError && (
          <p className={formStyles.dropboxError} role="alert">
            {driveError}
          </p>
        )}
        {showChips && cloudSourceShown && (
          <div className={formStyles.chipsRow}>
            <UploadSourceChips
              active={source}
              onChange={handleSourceChange}
              dropboxAvailable={isDropboxConfigured}
              googleDriveAvailable={isGoogleDriveConfigured}
            />
          </div>
        )}
        {downloadLink && (
          <a
            hidden
            target="_blank"
            aria-label="download link"
            href={downloadLink}
            download={getDownloadFileName(deckName || 'Untitled')}
            ref={downloadRef}
            rel="noreferrer"
          >
            {downloadLink}
          </a>
        )}
        <button
          aria-label={t('upload.form.uploadFileAria')}
          className={`${sharedStyles.hidden} ${formStyles.submitTrigger}`}
          ref={convertRef}
          type="submit"
        />
      </form>
    </>
  );
}

export default UploadForm;
