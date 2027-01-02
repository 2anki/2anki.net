import {
  parsePdfFallbackHeader,
  type PdfFallbackMode,
} from '../../../../lib/upload/pdfFallback';
import getHeadersFilename from '../../helpers/getHeadersFilename';
import type { EmptyBackSource } from '../../../DownloadsPage/components/EmptyBackNotice';
import {
  STRUCTURE_RESCUE_RULES,
  type StructureRescueRule,
} from '../../../DownloadsPage/helpers/parseStructureRescuedPayload';
import type {
  AiPreviewCard,
  BatchResult,
  HeldDeckState,
  PassFirstArm,
  ZoneState,
} from './hooks/useUploadFormState';

export function resolveDeckName(headers: Headers): string {
  const fileNameHeader = getHeadersFilename(headers);
  const fallback =
    headers.get('Content-Type') === 'application/zip'
      ? 'Your Decks.zip'
      : 'Your deck.apkg';
  return fileNameHeader ?? fallback;
}

export function singleDeckName(headers: Headers): string | null {
  const contentType = headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) return null;
  if (parseCardCountHeader(headers) === 0) return null;
  return resolveDeckName(headers);
}

export function parseCardCountHeader(headers: Headers): number | null {
  const cardCountHeader = headers.get('X-Card-Count');
  if (!cardCountHeader) return null;
  const parsed = Number.parseInt(cardCountHeader, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseNonNegativeIntHeader(
  headers: Headers,
  name: string
): number {
  const raw = headers.get(name);
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export const AI_CREDITS_WARNING_CODE = 'ai-credits-exhausted';
export const ZIP_PARTLY_RECOVERED_WARNING_CODE = 'zip-partly-recovered';
export const AI_GIFT_BUSY_WARNING_CODE = 'ai-gift-busy';
export const AI_CREDITS_BUSY_WARNING_CODE = 'ai-credits-busy';
export const AI_CREDITS_PARTIAL_WARNING_CODE = 'ai-credits-partial';
export const AI_CREDITS_PARTIAL_SLOW_WARNING_CODE = 'ai-credits-partial-slow';
export const AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE =
  'ai-credits-partial-stopped';

const ZIP_PHOTO_READS_CAPPED_CODE_RE =
  /^zip-photo-reads-capped:(zip|month|unavailable):(\d+):(\d+):(\d+)$/;

type WarningTranslator = (
  key: string,
  options: { defaultValue: string } & Record<string, string | number>
) => string;

function zipPhotoReadsCappedWarning(
  t: WarningTranslator,
  warning: string,
  warningCode: string
): string | null {
  const match = ZIP_PHOTO_READS_CAPPED_CODE_RE.exec(warningCode);
  if (match == null) return null;
  const [, limit, read, notRead, cap] = match;
  return t(`errors:upload.zip_photo_reads_capped.${limit}`, {
    count: Number(notRead),
    read: Number(read),
    cap: Number(cap),
    defaultValue: warning,
  });
}

export function displayedUploadWarning(
  t: WarningTranslator,
  warning: string | null | undefined,
  warningCode: string | null | undefined
): string | null | undefined {
  const photoReadsCapped =
    warning && warningCode
      ? zipPhotoReadsCappedWarning(t, warning, warningCode)
      : null;
  if (photoReadsCapped != null) return photoReadsCapped;
  if (warning && warningCode === ZIP_PARTLY_RECOVERED_WARNING_CODE) {
    return t('errors:upload.zip_partly_recovered.title', {
      defaultValue: warning,
    });
  }
  if (warning && warningCode === AI_GIFT_BUSY_WARNING_CODE) {
    return t('aiGift:busy', { defaultValue: warning });
  }
  if (warning && warningCode === AI_CREDITS_BUSY_WARNING_CODE) {
    return t('aicredits:busy', { defaultValue: warning });
  }
  if (warning && warningCode === AI_CREDITS_PARTIAL_WARNING_CODE) {
    return t('aicredits:partial', { defaultValue: warning });
  }
  if (warning && warningCode === AI_CREDITS_PARTIAL_SLOW_WARNING_CODE) {
    return t('aicredits:partialSlow', { defaultValue: warning });
  }
  if (warning && warningCode === AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE) {
    return t('aicredits:partialStopped', { defaultValue: warning });
  }
  return warning;
}

export interface ConversionSuccessHandlers {
  setWarningMessage: (value: string | null) => void;
  setWarningCode: (value: string | null) => void;
  setDeckName: (value: string) => void;
  setCardCount: (value: number | null) => void;
  setMcqCount: (value: number) => void;
  setMcqSkippedCount: (value: number) => void;
  setDroppedImageCount: (value: number) => void;
  setImageDropReason: (value: string | null) => void;
  setExpiredNotionImageCount: (value: number) => void;
  setColoredTextPageCount: (value: number) => void;
  setEmptyBackCount: (value: number) => void;
  setEmptyBackSource: (value: EmptyBackSource) => void;
  setBlankBackCount: (value: number) => void;
  setCardsLeftOut: (value: number) => void;
  setCherrySkippedCount: (value: number) => void;
  setFoldedToggleCount: (value: number) => void;
  setCardsHeldBack: (value: number) => void;
  setDeckCardCap: (value: number | null) => void;
  setHeldForPlan: (value: boolean) => void;
  setOverSplit: (value: boolean) => void;
  setCreditsUsed: (value: number) => void;
  setDownloadLink: (value: string | null) => void;
  setProgressWidth: (value: number) => void;
  setBatchResult: (value: BatchResult) => void;
  setHeldDeck: (value: HeldDeckState | null) => void;
  setAiPreviewCards: (value: AiPreviewCard[] | null) => void;
  setAiPreviewUnavailable: (value: boolean) => void;
  setClaudeEligible?: (value: boolean) => void;
  setZoneState: (value: ZoneState) => void;
  setStructureRescuedRule: (value: StructureRescueRule | null) => void;
  setPdfFallbackMode: (value: PdfFallbackMode | null) => void;
  /**
   * The body read failed but the server kept a copy: point the download at
   * it and let the form record what happened.
   */
  recoverDownload: (recoveryUrl: string, errorMessage: string) => void;
}

export function recoveryDownloadUrl(downloadKey: string): string {
  return `/api/download/u/${encodeURIComponent(downloadKey)}`;
}

export function parseStructureRescuedValue(
  value: unknown
): StructureRescueRule | null {
  return typeof value === 'string' &&
    (STRUCTURE_RESCUE_RULES as readonly string[]).includes(value)
    ? (value as StructureRescueRule)
    : null;
}

function isBatchResult(value: unknown): value is BatchResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'batch' &&
    Array.isArray((value as { decks?: unknown }).decks)
  );
}

interface HeldResult extends Omit<HeldDeckState, 'passFirstArm'> {
  kind: 'held';
  passFirstArm?: unknown;
}

function isPassFirstArm(value: unknown): value is PassFirstArm {
  return value === 'control' || value === 'pass_first';
}

function isHeldResult(value: unknown): value is HeldResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'held' &&
    typeof (value as { cardCount?: unknown }).cardCount === 'number' &&
    typeof (value as { cardsHeldBack?: unknown }).cardsHeldBack === 'number' &&
    typeof (value as { totalCards?: unknown }).totalCards === 'number'
  );
}

interface AiPreviewResult {
  kind: 'ai_preview';
  cards: AiPreviewCard[];
}

function isAiPreviewCard(value: unknown): value is AiPreviewCard {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { front?: unknown }).front === 'string' &&
    typeof (value as { back?: unknown }).back === 'string'
  );
}

function isAiPreviewResult(value: unknown): value is AiPreviewResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'ai_preview' &&
    Array.isArray((value as { cards?: unknown }).cards) &&
    (value as { cards: unknown[] }).cards.every(isAiPreviewCard)
  );
}

export async function applyConversionSuccess(
  response: Response,
  handlers: ConversionSuccessHandlers
): Promise<void> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    const body: unknown = await response.json();
    if (isBatchResult(body)) {
      handlers.setBatchResult(body);
      handlers.setDroppedImageCount(body.droppedImageCount ?? 0);
      handlers.setImageDropReason(body.imageDropReason ?? null);
      handlers.setExpiredNotionImageCount(body.expiredNotionImageCount ?? 0);
      handlers.setColoredTextPageCount(body.coloredTextPageCount ?? 0);
      handlers.setEmptyBackCount(body.emptyBackCount ?? 0);
      handlers.setBlankBackCount(body.blankBackCount ?? 0);
      handlers.setStructureRescuedRule(
        parseStructureRescuedValue(body.structureRescuedRule)
      );
      handlers.setProgressWidth(100);
      handlers.setZoneState('multiDeck');
      return;
    }
    if (isHeldResult(body)) {
      handlers.setHeldDeck({
        cardCount: body.cardCount,
        cardsHeldBack: body.cardsHeldBack,
        totalCards: body.totalCards,
        dayPassCard: body.dayPassCard === true,
        ...(typeof body.deckName === 'string' && body.deckName.length > 0
          ? { deckName: body.deckName }
          : {}),
        ...(typeof body.savedForHours === 'number' && body.savedForHours > 0
          ? { savedForHours: body.savedForHours }
          : {}),
        ...(body.cookieMinted === true ? { cookieMinted: true } : {}),
        ...(isPassFirstArm(body.passFirstArm)
          ? { passFirstArm: body.passFirstArm }
          : {}),
      });
      handlers.setProgressWidth(100);
      handlers.setZoneState('heldForSignup');
      return;
    }
    if (isAiPreviewResult(body)) {
      handlers.setAiPreviewCards(body.cards);
      handlers.setProgressWidth(100);
      handlers.setZoneState('aiPreviewGate');
      return;
    }
  }

  handlers.setWarningMessage(response.headers.get('X-Warning'));
  handlers.setWarningCode(response.headers.get('X-Warning-Code'));
  handlers.setDeckName(resolveDeckName(response.headers));
  const count = parseCardCountHeader(response.headers);
  handlers.setCardCount(count);
  handlers.setMcqCount(
    parseNonNegativeIntHeader(response.headers, 'X-MCQ-Count')
  );
  handlers.setMcqSkippedCount(
    parseNonNegativeIntHeader(response.headers, 'X-MCQ-Skipped-Count')
  );
  handlers.setDroppedImageCount(
    parseNonNegativeIntHeader(response.headers, 'X-Dropped-Assets')
  );
  handlers.setImageDropReason(response.headers.get('X-Image-Drop-Reason'));
  handlers.setExpiredNotionImageCount(
    parseNonNegativeIntHeader(response.headers, 'X-Expired-Notion-Assets')
  );
  handlers.setColoredTextPageCount(
    parseNonNegativeIntHeader(response.headers, 'X-Colored-Text-Pages')
  );
  handlers.setEmptyBackCount(
    parseNonNegativeIntHeader(response.headers, 'X-Empty-Back-Count')
  );
  handlers.setEmptyBackSource(
    response.headers.get('X-Empty-Back-Source') === 'notion'
      ? 'notion'
      : 'upload'
  );
  handlers.setBlankBackCount(
    parseNonNegativeIntHeader(response.headers, 'X-Blank-Back-Count')
  );
  handlers.setCardsLeftOut(
    parseNonNegativeIntHeader(response.headers, 'X-Cards-Left-Out')
  );
  handlers.setCherrySkippedCount(
    parseNonNegativeIntHeader(response.headers, 'X-Cherry-Skipped-Count')
  );
  handlers.setFoldedToggleCount(
    parseNonNegativeIntHeader(response.headers, 'X-Folded-Toggle-Count')
  );
  handlers.setCardsHeldBack(
    parseNonNegativeIntHeader(response.headers, 'X-Cards-Held-Back')
  );
  const deckCardCap = parseNonNegativeIntHeader(
    response.headers,
    'X-Deck-Card-Cap'
  );
  handlers.setDeckCardCap(deckCardCap > 0 ? deckCardCap : null);
  handlers.setHeldForPlan(response.headers.get('X-Held-For-Plan') === '1');
  handlers.setAiPreviewUnavailable(
    response.headers.get('X-AI-Preview-Unavailable') === '1'
  );
  handlers.setClaudeEligible?.(
    response.headers.get('X-Claude-Eligible') === '1'
  );
  handlers.setOverSplit(response.headers.get('X-Over-Split') === '1');
  handlers.setCreditsUsed(
    parseNonNegativeIntHeader(response.headers, 'X-Credits-Used')
  );
  handlers.setStructureRescuedRule(
    parseStructureRescuedValue(response.headers.get('X-Structure-Rescued'))
  );
  handlers.setPdfFallbackMode(
    parsePdfFallbackHeader(response.headers.get('X-Pdf-Fallback'))
  );
  // Read before the body: once blob() throws the headers are all we have.
  const downloadKey = response.headers.get('X-Download-Key');
  try {
    const blob = await response.blob();
    handlers.setDownloadLink(globalThis.URL.createObjectURL(blob));
  } catch (error) {
    if (downloadKey == null) {
      throw error;
    }
    handlers.recoverDownload(
      recoveryDownloadUrl(downloadKey),
      error instanceof Error ? error.message : String(error)
    );
  }
  handlers.setProgressWidth(100);
  if (count === 0) {
    handlers.setZoneState('emptyDeck');
  } else {
    handlers.setZoneState('success');
  }
}
