import path from 'node:path';
import type { AiGiftMode } from '../../lib/claude/aiCredits/gift/giftBalance';
import { paidWithCredits } from '../../lib/claude/aiCredits/creditPaidUpload/creditPaidUpload';
import pLimit from 'p-limit';
import { collectIssuedGuids } from '../../lib/anki/collectIssuedGuids';
import type { KnownGuids } from '../../lib/anki/guidLedgerTypes';
import type { UploadIdentityContext } from '../../lib/parser/DeckParser';
import CardOption from '../../lib/parser/Settings/CardOption';
import { ZIP_PARTLY_RECOVERED_WARNING } from '../../lib/zip/damagedZipMessage';
import { ZipHandler } from '../../lib/zip/zip';
import { uploadAiSubjectOf } from '../../lib/claude/providers/resolveCardModelProvider';
import type { ZipPhotoReadAllowance } from '../../lib/zip/zipPhotoReadAllowance';
import { zipPhotoReadsCappedWarning } from '../../lib/zip/zipPhotoReadsCappedWarning';
import { zipPhotoReadsFor } from './zipPhotoReadsFor';
import {
  PrepareDeck,
  prepareDeckInfoOnly,
  DeckInfoOnlyResult,
} from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import Package from '../../lib/parser/Package';
import type { CrossFileDedupState } from '../../lib/claude/ClaudeService';
import { PackageResult } from './GeneratePackagesUseCase';
import Workspace from '../../lib/parser/WorkSpace';
import { liftDecksToParent } from './liftDecksToParent';
import { getMaxUploadCount } from '../../lib/misc/getMaxUploadCount';

import { isZipContentFileSupported } from './isZipContentFileSupported';
import {
  ANKI_PACKAGE_ZIP_MESSAGE,
  isAnkiPackageZip,
  isZipOfAnkiDecks,
} from './isAnkiPackageZip';
import { convertAnkiAppDecksFromZip } from './convertAnkiAppDecksFromZip';
import { getRelevantFiles } from './getRelevantFiles';
import { enableMarkdownForMarkdownUploads } from './enableMarkdownForMarkdownUploads';
import CardGenerator from '../../lib/anki/CardGenerator';
import { resolvePerWorkerPythonCap } from '../../lib/pythonWorkerBudget';
import { isPdfFallbackChoiceSentinel } from '../../lib/pdf/pdfFallbackChoice';
import {
  isPdfPasswordSentinel,
  parsePdfPasswordSentinel,
} from '../../lib/pdf/pdfPasswordSentinel';
import { buildLockedPdfWarning } from '../../lib/pdf/lockedPdfWarning';
import { buildConversionFailureWarning } from './conversionFailureWarning';
import { isWordDocumentTooLongError } from '../../infrastracture/adapters/fileConversion/wordDocumentTooLong';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
import {
  EmptyDeckError,
  EmptyDeckReason,
  mostSpecificEmptyReason,
} from '../jobs/EmptyDeckError';
import {
  mergeRescueCandidates,
  type RescueCandidate,
} from '../../types/RescueCandidate';
import {
  createRemoteImageDownloader,
  type RemoteImageDownloader,
} from '../../services/NotionService/helpers/downloadRemoteImage';

const LOCKED_PDF = Symbol('locked-pdf');

interface LockedPdfEntry {
  marker: typeof LOCKED_PDF;
  filename: string;
}

function isLockedPdfEntry(value: unknown): value is LockedPdfEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as LockedPdfEntry).marker === LOCKED_PDF
  );
}

async function convertSkippingLockedPdf<T>(
  fileName: string,
  convert: () => Promise<T>
): Promise<T | LockedPdfEntry> {
  try {
    return await convert();
  } catch (error) {
    if (error instanceof Error && isPdfPasswordSentinel(error.message)) {
      return {
        marker: LOCKED_PDF,
        filename: parsePdfPasswordSentinel(error.message) ?? fileName,
      };
    }
    throw error;
  }
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

function withZipWarnings(
  zipHandler: ZipHandler,
  photoReads: ZipPhotoReadAllowance,
  result: PackageResult
): PackageResult {
  const zipWarnings: string[] = [];
  if (zipHandler.recoveredBrokenArchive) {
    zipWarnings.push(ZIP_PARTLY_RECOVERED_WARNING);
  }
  const photoNotice = zipHandler.keptUnreadPhotos ? photoReads.notice() : null;
  if (photoNotice != null) {
    zipWarnings.push(zipPhotoReadsCappedWarning(photoNotice));
  }
  if (zipWarnings.length === 0) return result;
  return {
    ...result,
    warnings: [...(result.warnings ?? []), ...zipWarnings],
  };
}

function withoutImageQuizReads(settings: CardOption): CardOption {
  const copy = Object.create(
    Object.getPrototypeOf(settings),
    Object.getOwnPropertyDescriptors(settings)
  );
  copy.imageQuizHtmlToAnki = false;
  return copy;
}

interface BatchOutcome {
  packages: Package[];
  warnings: string[];
  lockedPdfs: string[];
  failedFiles: string[];
  emptyReasons: EmptyDeckReason[];
  rescueCandidateSets: RescueCandidate[][];
}

// A file that produced no cards still knows why: it either threw an
// EmptyDeckError (prose text, a page with no toggles) or returned a zero-card
// result carrying the parser's classification. Capturing both keeps the reason
// from being flattened to unknown when the whole upload comes out empty.
// The upload page asks what a PDF with no readable text should become; that
// question belongs to the whole upload, so it is never recorded as one file's
// failure. A Word file or HTML page too long to convert, or a page nested too
// deeply, fails the whole upload too: the skipped-file notice never reaches the
// visitor, so skipping it would ship a deck with a document silently missing.
function rethrowWholeUploadFailure(error: unknown): void {
  if (error instanceof Error && isPdfFallbackChoiceSentinel(error.message)) {
    throw error;
  }
  if (
    isWordDocumentTooLongError(error) ||
    isHtmlTooLargeToParseError(error) ||
    isHtmlNestedTooDeeplyError(error)
  ) {
    throw error;
  }
}

function reasonFromRejection(error: unknown): EmptyDeckReason | undefined {
  return error instanceof EmptyDeckError ? error.reason : undefined;
}

function rescueFromRejection(error: unknown): RescueCandidate[] {
  return error instanceof EmptyDeckError ? error.rescueCandidates : [];
}

function reasonFromZeroCardResult(result: {
  cardCount?: number;
  emptyReason?: EmptyDeckReason;
}): EmptyDeckReason | undefined {
  return (result.cardCount ?? 0) === 0 ? result.emptyReason : undefined;
}

function rescueFromZeroCardResult(result: {
  cardCount?: number;
  rescueCandidates?: RescueCandidate[];
}): RescueCandidate[] {
  return (result.cardCount ?? 0) === 0 ? (result.rescueCandidates ?? []) : [];
}

interface BatchBuildContext {
  settings: CardOption;
  paying: boolean;
  workspace: Workspace;
  userId: number | null;
  anonymousPassId?: number | null;
  knownGuids?: KnownGuids;
  uploadIdentity?: UploadIdentityContext;
  remoteImageDownloads: RemoteImageDownloader;
  siblingNames: string[];
}

async function buildDeckBatch(
  fileNames: string[],
  zipHandler: ZipHandler,
  ctx: BatchBuildContext
): Promise<BatchOutcome> {
  const {
    settings,
    paying,
    workspace,
    userId,
    anonymousPassId,
    knownGuids,
    uploadIdentity,
    remoteImageDownloads,
    siblingNames,
  } = ctx;
  const packages: Package[] = [];
  const warnings: string[] = [];

  const deckWorkspaces = fileNames.map(() =>
    Workspace.subdir(workspace.location)
  );
  const settled = await Promise.allSettled(
    fileNames.map((fileName, index) => {
      const relevantFiles = getRelevantFiles(fileName, zipHandler.files);
      const deckSubWorkspace = deckWorkspaces[index];
      return convertSkippingLockedPdf(fileName, () =>
        prepareDeckInfoOnly(
          {
            name: fileName,
            files: relevantFiles,
            settings,
            noLimits: paying,
            workspace: deckSubWorkspace,
            userId,
            anonymousPassId,
            knownGuids,
            uploadIdentity,
            remoteImageDownloads,
            siblingNames,
          },
          deckSubWorkspace,
          deckSubWorkspace
        )
      );
    })
  );

  const lockedPdfs: string[] = [];
  const failedFiles: string[] = [];
  const emptyReasons: EmptyDeckReason[] = [];
  const rescueCandidateSets: RescueCandidate[][] = [];
  const preparedResults: DeckInfoOnlyResult[] = [];
  const workspaceOf = new Map<DeckInfoOnlyResult, Workspace>();
  settled.forEach((result, index) => {
    if (result.status === 'rejected') {
      rethrowWholeUploadFailure(result.reason);
      failedFiles.push(fileNames[index]);
      const reason = reasonFromRejection(result.reason);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromRejection(result.reason));
    } else if (isLockedPdfEntry(result.value)) {
      lockedPdfs.push(result.value.filename);
    } else {
      preparedResults.push(result.value);
      workspaceOf.set(result.value, deckWorkspaces[index]);
      const reason = reasonFromZeroCardResult(result.value);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromZeroCardResult(result.value));
    }
  });

  const batchResults = preparedResults.filter((r) => !r.needsIndividualBuild);
  const batchEntries = batchResults.map((r) => ({
    input: r.deckInfoPath,
    output: r.outputPath,
  }));

  const stragglers: { inputFileName: string }[] = preparedResults.filter(
    (r) => r.needsIndividualBuild
  );

  if (batchEntries.length > 0) {
    const gen = new CardGenerator(workspace.location);
    // The Python batch reports each built deck by printing its output path;
    // pairing by that path (never by position) keeps one skipped entry from
    // shifting every deck after it. A deck the batch failed to build — or a
    // batch process that died outright — retries on the individual path below
    // instead of silently shipping nothing (#4028).
    let producedPaths = new Set<string>();
    try {
      producedPaths = new Set(await gen.runBatch(batchEntries));
    } catch (error) {
      console.warn(
        '[batch-build] batch deck build failed, rebuilding decks individually',
        error
      );
    }

    for (const result of batchResults) {
      if (!producedPaths.has(result.outputPath)) {
        if (result.cardCount > 0) {
          stragglers.push(result);
        }
        continue;
      }
      const pkg = new Package(
        result.name,
        result.cardCount,
        result.mcqCount,
        result.mcqSkippedCount,
        result.droppedImageCount,
        result.emptyBackCount ?? 0,
        result.parsePath
      );
      pkg.engine = result.engine;
      pkg.score = result.score;
      pkg.inducedRule = result.inducedRule;
      pkg.guidEntries = [
        ...collectIssuedGuids(
          path.dirname(result.deckInfoPath),
          result.deck,
          knownGuids
        ),
        ...(result.guidEntries ?? []),
      ];
      pkg.uploadIdentityStats = result.uploadIdentityStats;
      pkg.expiredNotionImageCount = result.expiredNotionImageCount ?? 0;
      pkg.missingLocalImageCount = result.missingLocalImageCount ?? 0;
      pkg.plainTextFallbackImageCount = result.plainTextFallbackImageCount ?? 0;
      pkg.coloredTextPageCount = result.coloredTextPageCount ?? 0;
      pkg.cherrySkippedCount = result.cherrySkippedCount ?? 0;
      pkg.foldedToggleCount = result.foldedToggleCount ?? 0;
      pkg.notionEmptyBackCount = result.notionEmptyBackCount ?? 0;
      pkg.blankBackCount = result.blankBackCount ?? 0;
      pkg.apkgPath = path.resolve(result.outputPath);
      const deckWorkspace = workspaceOf.get(result);
      if (deckWorkspace != null) {
        await liftDecksToParent(deckWorkspace, workspace, [pkg]);
      }
      packages.push(pkg);
      if (result.warning) warnings.push(result.warning);
      warnings.push(...(result.failedFileWarnings ?? []));
    }
  }

  const stragglerOutcomes = await buildStragglerDecks(
    stragglers,
    zipHandler,
    ctx
  );
  packages.push(...stragglerOutcomes.packages);
  warnings.push(...stragglerOutcomes.warnings);
  lockedPdfs.push(...stragglerOutcomes.lockedPdfs);
  failedFiles.push(...stragglerOutcomes.failedFiles);
  emptyReasons.push(...stragglerOutcomes.emptyReasons);
  rescueCandidateSets.push(...stragglerOutcomes.rescueCandidateSets);

  return {
    packages,
    warnings,
    lockedPdfs,
    failedFiles,
    emptyReasons,
    rescueCandidateSets,
  };
}

async function buildStragglerDecks(
  stragglers: { inputFileName: string }[],
  zipHandler: ZipHandler,
  ctx: BatchBuildContext
): Promise<BatchOutcome> {
  const {
    settings,
    paying,
    workspace,
    userId,
    anonymousPassId,
    knownGuids,
    uploadIdentity,
    remoteImageDownloads,
    siblingNames,
  } = ctx;
  const packages: Package[] = [];
  const warnings: string[] = [];
  const lockedPdfs: string[] = [];
  const failedFiles: string[] = [];
  const emptyReasons: EmptyDeckReason[] = [];
  const rescueCandidateSets: RescueCandidate[][] = [];

  for (const straggler of stragglers) {
    const relevantFiles = getRelevantFiles(
      straggler.inputFileName,
      zipHandler.files
    );
    const deckWorkspace = Workspace.subdir(workspace.location);
    let outcome;
    try {
      outcome = await convertSkippingLockedPdf(
        straggler.inputFileName,
        async () => {
          const result = await PrepareDeck({
            name: straggler.inputFileName,
            files: relevantFiles,
            settings,
            noLimits: paying,
            workspace: deckWorkspace,
            userId,
            anonymousPassId,
            knownGuids,
            uploadIdentity,
            remoteImageDownloads,
            siblingNames,
          });
          await liftDecksToParent(
            deckWorkspace,
            workspace,
            result == null ? [] : [result]
          );
          return result;
        }
      );
    } catch (error) {
      rethrowWholeUploadFailure(error);
      failedFiles.push(straggler.inputFileName);
      const reason = reasonFromRejection(error);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromRejection(error));
      continue;
    }
    if (isLockedPdfEntry(outcome)) {
      lockedPdfs.push(outcome.filename);
    } else if (outcome) {
      const reason = reasonFromZeroCardResult(outcome);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromZeroCardResult(outcome));
      const pkg = new Package(
        outcome.name,
        outcome.cardCount ?? 0,
        outcome.mcqCount ?? 0,
        outcome.mcqSkippedCount ?? 0,
        outcome.droppedImageCount ?? 0,
        outcome.emptyBackCount ?? 0,
        outcome.parsePath
      );
      pkg.engine = outcome.engine;
      pkg.score = outcome.score;
      pkg.inducedRule = outcome.inducedRule;
      pkg.guidEntries = outcome.guidEntries;
      pkg.uploadIdentityStats = outcome.uploadIdentityStats;
      pkg.expiredNotionImageCount = outcome.expiredNotionImageCount ?? 0;
      pkg.missingLocalImageCount = outcome.missingLocalImageCount ?? 0;
      pkg.plainTextFallbackImageCount =
        outcome.plainTextFallbackImageCount ?? 0;
      pkg.coloredTextPageCount = outcome.coloredTextPageCount ?? 0;
      pkg.cherrySkippedCount = outcome.cherrySkippedCount ?? 0;
      pkg.foldedToggleCount = outcome.foldedToggleCount ?? 0;
      pkg.notionEmptyBackCount = outcome.notionEmptyBackCount ?? 0;
      pkg.blankBackCount = outcome.blankBackCount ?? 0;
      pkg.cardsLeftOut = outcome.cardsLeftOut ?? 0;
      pkg.apkgPath = outcome.apkgPath;
      packages.push(pkg);
      if (outcome.warning) warnings.push(outcome.warning);
      warnings.push(...(outcome.failedFileWarnings ?? []));
    }
  }

  return {
    packages,
    warnings,
    lockedPdfs,
    failedFiles,
    emptyReasons,
    rescueCandidateSets,
  };
}

async function buildClaudeFlashcardDeck(
  rootName: string,
  zipHandler: ZipHandler,
  settings: CardOption,
  paying: boolean,
  workspace: Workspace,
  onProgress: ((step: string) => void) | undefined,
  ctx: {
    userId: number | null;
    anonymousPassId?: number | null;
    aiGift?: AiGiftMode | null;
    boughtCredits?: boolean;
    requestId?: string;
    crossFileDedup?: CrossFileDedupState;
    remoteImageDownloads: RemoteImageDownloader;
  }
): Promise<PackageResult> {
  const deck = await PrepareDeck({
    name: rootName,
    files: zipHandler.files,
    settings,
    noLimits: paying,
    workspace,
    onProgress,
    userId: ctx.userId,
    anonymousPassId: ctx.anonymousPassId,
    aiGift: ctx.aiGift,
    ...(ctx.boughtCredits === true ? { boughtCredits: true } : {}),
    requestId: ctx.requestId,
    crossFileDedup: ctx.crossFileDedup,
    remoteImageDownloads: ctx.remoteImageDownloads,
  });

  const packages: Package[] = [];
  const warnings: string[] = [];
  if (deck) {
    const pkg = new Package(
      deck.name,
      deck.cardCount ?? 0,
      deck.mcqCount ?? 0,
      deck.mcqSkippedCount ?? 0,
      deck.droppedImageCount ?? 0,
      deck.emptyBackCount ?? 0,
      deck.parsePath
    );
    pkg.engine = deck.engine;
    pkg.expiredNotionImageCount = deck.expiredNotionImageCount ?? 0;
    pkg.missingLocalImageCount = deck.missingLocalImageCount ?? 0;
    pkg.plainTextFallbackImageCount = deck.plainTextFallbackImageCount ?? 0;
    pkg.coloredTextPageCount = deck.coloredTextPageCount ?? 0;
    pkg.cherrySkippedCount = deck.cherrySkippedCount ?? 0;
    pkg.foldedToggleCount = deck.foldedToggleCount ?? 0;
    pkg.notionEmptyBackCount = deck.notionEmptyBackCount ?? 0;
    pkg.blankBackCount = deck.blankBackCount ?? 0;
    pkg.cardsLeftOut = deck.cardsLeftOut ?? 0;
    pkg.apkgPath = deck.apkgPath;
    packages.push(pkg);
    if (deck.warning) warnings.push(deck.warning);
    warnings.push(...(deck.failedFileWarnings ?? []));
  }
  return { packages, warnings };
}

async function buildAllInOneSlot(
  supportedFileNames: string[],
  zipHandler: ZipHandler,
  cap: number,
  ctx: BatchBuildContext,
  cardLimit?: number
): Promise<PackageResult> {
  const {
    settings,
    paying,
    workspace,
    userId,
    anonymousPassId,
    knownGuids,
    uploadIdentity,
    remoteImageDownloads,
    siblingNames,
  } = ctx;
  // Partial delivery only has a coherent "first N cards" meaning for a zip that
  // resolves to a single deck; a per-file limit on a multi-deck zip would cap
  // every deck at N and over-deliver, so it only applies to a lone content file.
  const perFileCardLimit =
    supportedFileNames.length === 1 ? cardLimit : undefined;
  const limit = pLimit(cap);
  const settled = await Promise.allSettled(
    supportedFileNames.map((fileName) =>
      limit(() => {
        const relevantFiles = getRelevantFiles(fileName, zipHandler.files);
        // Every conversion needs its own workspace. CustomExporter writes
        // deck_info.json at a fixed path inside it, and the Python child reads
        // that file hundreds of milliseconds later — so with a shared workspace
        // a concurrent conversion overwrites the payload first and both
        // processes build the same deck.
        const deckWorkspace = Workspace.subdir(workspace.location);
        return convertSkippingLockedPdf(fileName, async () => {
          const result = await PrepareDeck({
            name: fileName,
            files: relevantFiles,
            settings,
            noLimits: paying,
            workspace: deckWorkspace,
            userId,
            anonymousPassId,
            knownGuids,
            uploadIdentity,
            cardLimit: perFileCardLimit,
            remoteImageDownloads,
            siblingNames,
          });
          await liftDecksToParent(
            deckWorkspace,
            workspace,
            result == null ? [] : [result]
          );
          return result;
        });
      })
    )
  );

  const packages: Package[] = [];
  const warnings: string[] = [];
  const lockedPdfs: string[] = [];
  const failedFiles: string[] = [];
  const emptyReasons: EmptyDeckReason[] = [];
  const rescueCandidateSets: RescueCandidate[][] = [];
  let cardsHeldBack: number | undefined;
  settled.forEach((result, index) => {
    if (result.status === 'rejected') {
      rethrowWholeUploadFailure(result.reason);
      failedFiles.push(supportedFileNames[index]);
      const reason = reasonFromRejection(result.reason);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromRejection(result.reason));
      return;
    }
    const outcome = result.value;
    if (isLockedPdfEntry(outcome)) {
      lockedPdfs.push(outcome.filename);
    } else if (outcome) {
      const reason = reasonFromZeroCardResult(outcome);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromZeroCardResult(outcome));
      const pkg = new Package(
        outcome.name,
        outcome.cardCount ?? 0,
        outcome.mcqCount ?? 0,
        outcome.mcqSkippedCount ?? 0,
        outcome.droppedImageCount ?? 0,
        outcome.emptyBackCount ?? 0,
        outcome.parsePath
      );
      pkg.engine = outcome.engine;
      pkg.score = outcome.score;
      pkg.inducedRule = outcome.inducedRule;
      pkg.guidEntries = outcome.guidEntries;
      pkg.uploadIdentityStats = outcome.uploadIdentityStats;
      pkg.expiredNotionImageCount = outcome.expiredNotionImageCount ?? 0;
      pkg.missingLocalImageCount = outcome.missingLocalImageCount ?? 0;
      pkg.plainTextFallbackImageCount =
        outcome.plainTextFallbackImageCount ?? 0;
      pkg.coloredTextPageCount = outcome.coloredTextPageCount ?? 0;
      pkg.cherrySkippedCount = outcome.cherrySkippedCount ?? 0;
      pkg.foldedToggleCount = outcome.foldedToggleCount ?? 0;
      pkg.notionEmptyBackCount = outcome.notionEmptyBackCount ?? 0;
      pkg.blankBackCount = outcome.blankBackCount ?? 0;
      pkg.cardsLeftOut = outcome.cardsLeftOut ?? 0;
      pkg.apkgPath = outcome.apkgPath;
      packages.push(pkg);
      if (outcome.warning) warnings.push(outcome.warning);
      warnings.push(...(outcome.failedFileWarnings ?? []));
      if (perFileCardLimit != null) {
        cardsHeldBack = outcome.cardsHeldBack ?? 0;
      }
    }
  });
  appendLockedPdfWarning(warnings, lockedPdfs);
  appendConversionFailureWarning(warnings, failedFiles);
  return {
    packages,
    warnings,
    cardsHeldBack,
    emptyReason: emptyReasonForEmptyResult(packages, emptyReasons),
    rescueCandidates: rescueForEmptyResult(packages, rescueCandidateSets),
  };
}

// Only attach a reason when the slot produced no cards at all; a zip where one
// file converted and another came up empty is a success, and tagging it with
// the empty file's reason would mislabel it.
function emptyReasonForEmptyResult(
  packages: Package[],
  emptyReasons: EmptyDeckReason[]
): EmptyDeckReason | undefined {
  const totalCards = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
  if (totalCards > 0 || emptyReasons.length === 0) {
    return undefined;
  }
  return mostSpecificEmptyReason(emptyReasons);
}

// Same gate as the reason: candidates are only offered when the whole slot
// produced nothing, so a zip that half converted never shows rescue buttons.
function rescueForEmptyResult(
  packages: Package[],
  rescueCandidateSets: RescueCandidate[][]
): RescueCandidate[] | undefined {
  const totalCards = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
  if (totalCards > 0) {
    return undefined;
  }
  const merged = mergeRescueCandidates(rescueCandidateSets);
  return merged.length > 0 ? merged : undefined;
}

function appendLockedPdfWarning(warnings: string[], lockedPdfs: string[]) {
  const lockedWarning = buildLockedPdfWarning(lockedPdfs);
  if (lockedWarning) warnings.push(lockedWarning);
}

function appendConversionFailureWarning(
  warnings: string[],
  failedFiles: string[]
) {
  const failureWarning = buildConversionFailureWarning(failedFiles);
  if (failureWarning) warnings.push(failureWarning);
}

export interface GetPackagesFromZipOptions {
  knownGuids?: KnownGuids;
  uploadIdentity?: UploadIdentityContext;
  requestId?: string;
  crossFileDedup?: CrossFileDedupState;
  cardLimit?: number;
  anonymousPassId?: number | null;
  aiGift?: AiGiftMode | null;
  boughtCredits?: boolean;
  remoteImageDownloads?: RemoteImageDownloader;
  photoReads?: ZipPhotoReadAllowance;
}

export const getPackagesFromZip = async (
  fileContents: Buffer | Uint8Array | string | undefined,
  paying: boolean,
  settings: CardOption,
  workspace: Workspace,
  onProgress?: (step: string) => void,
  userId: number | null = null,
  options: GetPackagesFromZipOptions = {}
): Promise<PackageResult> => {
  const {
    knownGuids,
    uploadIdentity,
    requestId,
    crossFileDedup,
    cardLimit,
    anonymousPassId,
    aiGift,
    boughtCredits,
  } = options;
  if (!fileContents) {
    return { packages: [] };
  }
  const remoteImageDownloads =
    options.remoteImageDownloads ?? createRemoteImageDownloader();

  const photoReads =
    options.photoReads ??
    zipPhotoReadsFor({
      userId,
      anonymousPassId: anonymousPassId ?? null,
      requestId,
    });
  const zipHandler = new ZipHandler(
    uploadAiSubjectOf(userId, settings.agreedAiProvider),
    photoReads,
    getMaxUploadCount(paying)
  );
  const withZipNotices = (result: PackageResult) =>
    withZipWarnings(zipHandler, photoReads, result);
  await zipHandler.build(
    fileContents as Uint8Array,
    paying,
    settings,
    workspace.location
  );

  const zipFileNames = zipHandler.getFileNames();
  if (isAnkiPackageZip(zipFileNames) || isZipOfAnkiDecks(zipFileNames)) {
    throw new Error(ANKI_PACKAGE_ZIP_MESSAGE);
  }

  const ankiAppResult = await convertAnkiAppDecksFromZip(
    zipHandler.files,
    workspace,
    { isFree: !paying }
  );
  if (ankiAppResult) {
    return withZipNotices(ankiAppResult);
  }

  const fileNames = zipHandler.getFileNames();
  const supportedFileNames = fileNames.filter(isZipContentFileSupported);
  const markdownSettings = enableMarkdownForMarkdownUploads(
    fileNames,
    settings
  );
  const effectiveSettings = zipHandler.keptUnreadPhotos
    ? withoutImageQuizReads(markdownSettings)
    : markdownSettings;

  const claudeCardsAllowed =
    paying || paidWithCredits({ aiGift, boughtCredits });
  if (
    effectiveSettings.claudeAIFlashcards &&
    claudeCardsAllowed &&
    fileNames.length > 0
  ) {
    return withZipNotices(
      await buildClaudeFlashcardDeck(
        fileNames[0],
        zipHandler,
        effectiveSettings,
        paying,
        workspace,
        onProgress,
        {
          userId,
          requestId,
          crossFileDedup,
          anonymousPassId,
          aiGift,
          boughtCredits,
          remoteImageDownloads,
        }
      )
    );
  }

  const cap = resolvePerWorkerPythonCap();
  const batchSize = Math.ceil(supportedFileNames.length / cap);
  const batchCtx: BatchBuildContext = {
    settings: effectiveSettings,
    paying,
    workspace,
    userId,
    anonymousPassId,
    knownGuids,
    uploadIdentity,
    remoteImageDownloads,
    siblingNames: supportedFileNames,
  };

  if (supportedFileNames.length <= 1 || batchSize <= 1) {
    return withZipNotices(
      await buildAllInOneSlot(
        supportedFileNames,
        zipHandler,
        cap,
        batchCtx,
        cardLimit
      )
    );
  }

  const chunks = chunkArray(supportedFileNames, batchSize);
  const limit = pLimit(cap);

  const settledChunks = await Promise.allSettled(
    chunks.map((chunk) =>
      limit(() => buildDeckBatch(chunk, zipHandler, batchCtx))
    )
  );

  const packages: Package[] = [];
  const warnings: string[] = [];
  const lockedPdfs: string[] = [];
  const failedFiles: string[] = [];
  const emptyReasons: EmptyDeckReason[] = [];
  const rescueCandidateSets: RescueCandidate[][] = [];
  settledChunks.forEach((result, index) => {
    if (result.status === 'rejected') {
      rethrowWholeUploadFailure(result.reason);
      failedFiles.push(...chunks[index]);
      const reason = reasonFromRejection(result.reason);
      if (reason != null) emptyReasons.push(reason);
      rescueCandidateSets.push(rescueFromRejection(result.reason));
      return;
    }
    packages.push(...result.value.packages);
    warnings.push(...result.value.warnings);
    lockedPdfs.push(...result.value.lockedPdfs);
    failedFiles.push(...result.value.failedFiles);
    emptyReasons.push(...result.value.emptyReasons);
    rescueCandidateSets.push(...result.value.rescueCandidateSets);
  });
  appendLockedPdfWarning(warnings, lockedPdfs);
  appendConversionFailureWarning(warnings, failedFiles);

  return withZipNotices({
    packages,
    warnings,
    emptyReason: emptyReasonForEmptyResult(packages, emptyReasons),
    rescueCandidates: rescueForEmptyResult(packages, rescueCandidateSets),
  });
};
