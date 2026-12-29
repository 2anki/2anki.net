import { useCallback, useState } from 'react';
import type { UploadErrorBody } from '../../../../../types/UploadErrorBody';
import type {
  PdfChoicePrompt,
  PdfFallbackMode,
} from '../../../../../lib/upload/pdfFallback';
import type { StructureRescueRule } from '../../../../DownloadsPage/helpers/parseStructureRescuedPayload';
import type { UploadSource } from '../UploadSourceChips';
import type { EmptyBackSource } from '../../../../DownloadsPage/components/EmptyBackNotice';
import type { MonthlyLimitRefusal } from '../../../../../lib/limits/monthlyLimitRefusal';

export type ZoneState =
  | 'idle'
  | 'packaging'
  | 'converting'
  | 'success'
  | 'multiDeck'
  | 'emptyDeck'
  | 'imageOnly'
  | 'limitReached'
  | 'error'
  | 'lockedPdf'
  | 'heldForSignup'
  | 'claimingHeld'
  | 'heldReady'
  | 'heldExpired'
  | 'aiPreviewGate'
  | 'choosePdfMode'
  | 'chooseWordLayout';

export type PassFirstArm = 'control' | 'pass_first';

export interface HeldDeckState {
  cardCount: number;
  cardsHeldBack: number;
  totalCards: number;
  deckName?: string;
  savedForHours?: number;
  dayPassCard?: boolean;
  cookieMinted?: boolean;
  passFirstArm?: PassFirstArm;
}

export interface AiPreviewCard {
  front: string;
  back: string;
}

export interface BatchDeck {
  name: string;
  filename: string;
  downloadUrl: string;
}

export interface BatchResult {
  workspaceId: string;
  deckCount: number;
  decks: BatchDeck[];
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

export interface LockedPdfInfo {
  filename: string;
  file: File;
}

export interface LimitInfo {
  filename: string | null;
  oversizedFileName: string | null;
  fileSizeBytes: number | null;
  kind: 'file_size' | 'card_count';
  monthlyLimit?: MonthlyLimitRefusal | null;
}

export function useUploadFormState(onReset: () => void) {
  const [zoneState, setShownZoneState] = useState<ZoneState>('idle');
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [downloadLink, setDownloadLink] = useState<string | null>(null);
  const [downloadRecovered, setDownloadRecovered] = useState(false);
  const [deckName, setDeckName] = useState('');
  const [cardCount, setCardCount] = useState<number | null>(null);
  const [mcqCount, setMcqCount] = useState<number>(0);
  const [mcqSkippedCount, setMcqSkippedCount] = useState<number>(0);
  const [droppedImageCount, setDroppedImageCount] = useState<number>(0);
  const [imageDropReason, setImageDropReason] = useState<string | null>(null);
  const [expiredNotionImageCount, setExpiredNotionImageCount] =
    useState<number>(0);
  const [coloredTextPageCount, setColoredTextPageCount] = useState<number>(0);
  const [emptyBackCount, setEmptyBackCount] = useState<number>(0);
  const [emptyBackSource, setEmptyBackSource] =
    useState<EmptyBackSource>('upload');
  const [blankBackCount, setBlankBackCount] = useState<number>(0);
  const [cardsLeftOut, setCardsLeftOut] = useState<number>(0);
  const [cherrySkippedCount, setCherrySkippedCount] = useState<number>(0);
  const [foldedToggleCount, setFoldedToggleCount] = useState<number>(0);
  const [cardsHeldBack, setCardsHeldBack] = useState<number>(0);
  const [heldForPlan, setHeldForPlan] = useState(false);
  const [deckCardCap, setDeckCardCap] = useState<number | null>(null);
  const [heldDeck, setHeldDeck] = useState<HeldDeckState | null>(null);
  const [aiPreviewCards, setAiPreviewCards] = useState<AiPreviewCard[] | null>(
    null
  );
  const [aiPreviewUnavailable, setAiPreviewUnavailable] = useState(false);
  const [claudeEligible, setClaudeEligible] = useState(false);
  const [overSplit, setOverSplit] = useState(false);
  const [creditsUsed, setCreditsUsed] = useState<number>(0);
  const [structureRescuedRule, setStructureRescuedRule] =
    useState<StructureRescueRule | null>(null);
  const [pdfChoice, setPdfChoice] = useState<PdfChoicePrompt | null>(null);
  const [pdfFallbackMode, setPdfFallbackMode] =
    useState<PdfFallbackMode | null>(null);
  const [mcqDrawerOpen, setMcqDrawerOpen] = useState(false);
  const [mcqShowAnswer, setMcqShowAnswer] = useState(false);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [warningCode, setWarningCode] = useState<string | null>(null);
  const [limitInfo, setLimitInfo] = useState<LimitInfo | null>(null);
  const [localError, setLocalError] = useState<UploadErrorBody | null>(null);
  const [progressWidth, setProgressWidth] = useState(10);
  const [progressSlow, setProgressSlow] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
  const setZoneState = useCallback((next: ZoneState) => {
    if (next === 'converting') setProgressSlow(false);
    setShownZoneState(next);
  }, []);
  const [showFallback, setShowFallback] = useState(false);
  const [dropboxFilename, setDropboxFilename] = useState<string | null>(null);
  const [dropboxPending, setDropboxPending] = useState(false);
  const [dropboxError, setDropboxError] = useState<string | null>(null);
  const [driveFilename, setDriveFilename] = useState<string | null>(null);
  const [driveMimeType, setDriveMimeType] = useState<string | null>(null);
  const [drivePending, setDrivePending] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [source, setSource] = useState<UploadSource>('local');
  const [showInlineChat, setShowInlineChat] = useState(false);
  const [showErrorInlineChat, setShowErrorInlineChat] = useState(false);
  const [lockedPdfInfo, setLockedPdfInfo] = useState<LockedPdfInfo | null>(
    null
  );
  const [pdfCredential, setPdfCredential] = useState('');
  const [pdfUnlockError, setPdfUnlockError] = useState<string | null>(null);
  const [pdfAttemptCount, setPdfAttemptCount] = useState(0);
  const [networkRetryFiles, setNetworkRetryFiles] = useState<File[] | null>(
    null
  );
  const [unreadableFile, setUnreadableFile] = useState<File | null>(null);

  const resetForm = () => {
    setZoneState('idle');
    setBatchResult(null);
    setDownloadLink(null);
    setDownloadRecovered(false);
    setDeckName('');
    setCardCount(null);
    setMcqCount(0);
    setMcqSkippedCount(0);
    setDroppedImageCount(0);
    setImageDropReason(null);
    setExpiredNotionImageCount(0);
    setColoredTextPageCount(0);
    setEmptyBackCount(0);
    setEmptyBackSource('upload');
    setBlankBackCount(0);
    setCardsLeftOut(0);
    setCherrySkippedCount(0);
    setFoldedToggleCount(0);
    setCardsHeldBack(0);
    setDeckCardCap(null);
    setHeldForPlan(false);
    setHeldDeck(null);
    setAiPreviewCards(null);
    setAiPreviewUnavailable(false);
    setClaudeEligible(false);
    setOverSplit(false);
    setCreditsUsed(0);
    setStructureRescuedRule(null);
    setPdfChoice(null);
    setPdfFallbackMode(null);
    setMcqDrawerOpen(false);
    setMcqShowAnswer(false);
    setWarningMessage(null);
    setWarningCode(null);
    setLimitInfo(null);
    setLocalError(null);
    setProgressWidth(10);
    setProgressSlow(false);
    setUploadingFiles([]);
    setShowFallback(false);
    setDropboxFilename(null);
    setDropboxError(null);
    setDriveFilename(null);
    setDriveMimeType(null);
    setDriveError(null);
    setSource('local');
    setShowInlineChat(false);
    setShowErrorInlineChat(false);
    setLockedPdfInfo(null);
    setPdfCredential('');
    setPdfUnlockError(null);
    setPdfAttemptCount(0);
    setNetworkRetryFiles(null);
    setUnreadableFile(null);
    onReset();
  };

  return {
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
    overSplit,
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
    progressWidth,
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
  };
}
