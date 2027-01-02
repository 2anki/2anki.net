import { isClaudeApiError } from '../../lib/errors/claudeApiError';
import { getEventsSink } from '../../services/events/eventsSinkInstance';
import { WordLayoutChoiceError } from '../../lib/upload/wordLayoutChoice';
import { takeCreditPaidStop } from '../../lib/claude/aiSpendGuard';
import { runCancellableConversion } from '../../lib/claude/conversionCancel';
import { getDatabase } from '../../data_layer';
import { createJobCancelReader } from '../../data_layer/createJobCancelReader';
import type { AiGiftMode } from '../../lib/claude/aiCredits/gift/giftBalance';
import { filesLeftOutOfCreditPaidJob } from '../../lib/claude/aiCredits/creditPaidUpload/creditPaidMonthCards';
import {
  paidWithCredits,
  type UploadCreditFunding,
} from '../../lib/claude/aiCredits/creditPaidUpload/creditPaidUpload';
import {
  mergeRescueCandidates,
  type RescueCandidate,
} from '../../types/RescueCandidate';
import { track } from '../../services/events/track';
import { UploadedFile } from '../../lib/storage/types';
import type { KnownGuids } from '../../lib/anki/guidLedgerTypes';
import type { UploadIdentityContext } from '../../lib/parser/DeckParser';
import CardOption from '../../lib/parser/Settings/CardOption';
import { processUploadedPdf } from './processUploadedPdf';
import Package from '../../lib/parser/Package';
import fs from 'fs';
import path from 'path';
import pLimit from 'p-limit';
import { asReadableUpload } from '../../lib/rtf/readableUpload';
import { hasUnknownExtension } from '../../lib/storage/sniffUpload';
import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import { PythonExitError } from '../../lib/anki/buildPythonExitError';
import { scrubPythonRawOutputTail } from '../../lib/anki/redactPythonOutput';
import {
  isImageFile,
  isCompressedFile,
  isPPTFile,
  isDocxFile,
  isOpmlFile,
  isBrainstormsJsonFile,
  isEpubFile,
  isKindleClippingsFile,
  isAnkiDeckFile,
  isAnkiAppExportXml,
  isXmlFile,
} from '../../lib/storage/checks';
import { getPackagesFromZip } from './getPackagesFromZip';
import { liftDecksToParent } from './liftDecksToParent';
import { resolvePerWorkerPythonCap } from '../../lib/pythonWorkerBudget';
import {
  aiFileFailedWarning,
  aiFileFailureReason,
} from '../../lib/claude/aiFileFailure';
import { AiProviderUnavailableError } from '../../lib/claude/providers/AiProviderUnavailableError';
import { AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE } from '../../lib/claude/aiCredits/uploadWarning';
import { AI_FILE_CONCURRENCY } from '../../lib/claude/aiFileConcurrency';
import { isWorkerTerminationError } from '../../lib/workerTermination';
import Workspace from '../../lib/parser/WorkSpace';
import { detectOverSplit } from '../../lib/parser/detectOverSplit';
import { isZipContentFileSupported } from './isZipContentFileSupported';
import { routedAwayFromClaude } from './routedAwayFromClaude';
import {
  CrossFileDedupState,
  createCrossFileDedupState,
  collectNewFingerprints,
} from '../../lib/claude/ClaudeService';
import {
  convertMindmapFileToApkg,
  describeMindmapCardsLeftOut,
} from './ConvertMindmapFileUseCase';
import {
  convertAnkiAppExportToApkg,
  describeSkippedMediaOnlyCards,
} from './ConvertAnkiAppExportUseCase';
import {
  buildVocabDeckFromEpub,
  buildVocabDeckFromKindleClippings,
} from './BuildVocabDeckUseCase';
import {
  EmptyDeckError,
  EmptyDeckReason,
  mostSpecificEmptyReason,
} from '../jobs/EmptyDeckError';
import {
  UploadGenerationFailure,
  UploadGenerationResult,
  UploadGenerationTask,
} from './uploadGenerationTypes';
import {
  createRemoteImageDownloader,
  type RemoteImageDownloader,
} from '../../services/NotionService/helpers/downloadRemoteImage';

function logFileRead(
  readStartedAt: number,
  mode: 'buffer' | 'disk' | 'buffer-fallback',
  contents: Buffer
): void {
  console.info('[upload] tempfile read', {
    readMs: Date.now() - readStartedAt,
    mode,
    fileSizeBytes: contents.byteLength,
  });
}

export function getFileContents(file: UploadedFile): Buffer {
  const readStartedAt = Date.now();
  let result: Buffer;

  if (!file.path) {
    if (file.buffer == null) {
      throw new Error('Uploaded file has neither a path nor a buffer');
    }
    result = Buffer.from(file.buffer);
    logFileRead(readStartedAt, 'buffer', result);
    return result;
  }

  try {
    if (fs.existsSync(file.path)) {
      result = fs.readFileSync(file.path);
      logFileRead(readStartedAt, 'disk', result);
      return result;
    }
  } catch (error) {
    throw new Error(
      `Error reading file at path: ${file.path}: ${String(error)}`
    );
  }

  if (file.buffer == null) {
    throw new Error(
      'Uploaded file is no longer available on disk and has no buffer fallback'
    );
  }
  result = Buffer.from(file.buffer);
  logFileRead(readStartedAt, 'buffer-fallback', result);
  return result;
}

interface FileResult {
  packages: Package[];
  warnings: string[];
  cardsHeldBack?: number;
  emptyReason?: EmptyDeckReason;
  rescueCandidates?: RescueCandidate[];
}

// Mirror the exact set of files processFile routes into PrepareDeck's Claude
// branch (single content files and zips), so the dedup gate opens on the same
// files the sequential/backstop path will actually see. Zips count as one
// container: their true content-file count is only known after extraction, and
// the emitted source_file_count uses filesProcessed for the accurate number.
export function reachesClaudeContentPath(
  file: UploadedFile,
  paying: boolean,
  settings: CardOption
): boolean {
  const name = file.originalname;
  if (routedAwayFromClaude(name)) return false;
  const isImageQuiz =
    paying && settings.imageQuizHtmlToAnki && isImageFile(name);
  const isSingleContent =
    isZipContentFileSupported(name) || isPPTFile(name) || isImageQuiz;
  return Boolean(
    isSingleContent || isCompressedFile(name) || hasUnknownExtension(name)
  );
}

export function countAiContentFiles(
  files: UploadedFile[],
  paying: boolean,
  settings: CardOption
): number {
  return files.filter((f) => reachesClaudeContentPath(f, paying, settings))
    .length;
}

export function shouldDedupeAcrossFiles(
  paying: boolean,
  settings: CardOption,
  files: UploadedFile[]
): boolean {
  return (
    paying &&
    settings.claudeAIFlashcards &&
    countAiContentFiles(files, paying, settings) >= 2
  );
}

// Cross-deck dedup (#4243) needs the accumulator whenever a signed-in paying
// user runs the AI path over at least one content file — even a single file,
// so it dedupes against their prior decks and records its own fingerprints for
// next time. Anonymous or multi-file uploads still go through
// shouldDedupeAcrossFiles for the same-upload backstop.
export function shouldDedupeAcrossDecks(
  paying: boolean,
  settings: CardOption,
  files: UploadedFile[],
  userId: number | null
): boolean {
  return (
    userId != null &&
    paying &&
    settings.claudeAIFlashcards &&
    countAiContentFiles(files, paying, settings) >= 1
  );
}

function withApkgPath(pkg: Package, apkgPath: string | undefined): Package {
  pkg.apkgPath = apkgPath;
  return pkg;
}

async function processFile(
  file: UploadedFile,
  fileContents: Buffer,
  paying: boolean,
  settings: CardOption,
  workspace: Workspace,
  onProgress: (step: string) => void,
  userId: number | null,
  remoteImageDownloads: RemoteImageDownloader,
  knownGuids?: KnownGuids,
  crossFileDedup?: CrossFileDedupState,
  requestId?: string,
  uploadIdentity?: UploadIdentityContext,
  cardLimit?: number,
  anonymousPassId?: number | null,
  aiGift?: AiGiftMode | null,
  boughtCredits?: boolean,
  siblingNames?: string[]
): Promise<FileResult> {
  const packages: Package[] = [];
  const warnings: string[] = [];
  let cardsHeldBack: number | undefined;
  let emptyReason: EmptyDeckReason | undefined;
  let rescueCandidates: RescueCandidate[] | undefined;
  const filename = file.originalname;
  const key = file.key;

  if (isAnkiDeckFile(filename)) {
    throw new Error(
      `"${filename}" is already an Anki deck. 2anki converts source files like Notion HTML exports, not existing decks.`
    );
  }

  if (isAnkiAppExportXml(fileContents) || isXmlFile(filename)) {
    const result = await convertAnkiAppExportToApkg(
      filename,
      fileContents,
      workspace.location,
      { isFree: !paying }
    );
    packages.push(
      withApkgPath(
        new Package(result.deckName, result.cardCount, 0, 0),
        result.apkgPath
      )
    );
    if (result.skippedMediaOnlyCount > 0) {
      warnings.push(
        describeSkippedMediaOnlyCards(result.skippedMediaOnlyCount)
      );
    }
    return { packages, warnings };
  }

  if (isOpmlFile(filename) || isBrainstormsJsonFile(filename)) {
    const result = await convertMindmapFileToApkg(
      filename,
      fileContents,
      workspace.location,
      { isFree: !paying }
    );
    packages.push(
      withApkgPath(
        new Package(result.deckName, result.cardCount, 0, 0),
        result.apkgPath
      )
    );
    if (result.cardsLeftOut > 0) {
      warnings.push(describeMindmapCardsLeftOut(result.cardsLeftOut));
    }
    return { packages, warnings };
  }

  if (isKindleClippingsFile(filename)) {
    const result = await buildVocabDeckFromKindleClippings({
      file: { name: filename, contents: fileContents },
      settings,
      workspace,
      isFree: !paying,
    });
    packages.push(
      withApkgPath(
        new Package(result.name, result.cardCount, 0, 0),
        result.apkgPath
      )
    );
    return { packages, warnings };
  }

  if (isEpubFile(filename)) {
    const result = await buildVocabDeckFromEpub({
      file: { name: filename, contents: fileContents },
      settings,
      workspace,
      isFree: !paying,
    });
    packages.push(
      withApkgPath(
        new Package(result.name, result.cardCount, 0, 0),
        result.apkgPath
      )
    );
    return { packages, warnings };
  }

  const allowImageQuizHtmlToAnki =
    paying && settings.imageQuizHtmlToAnki && isImageFile(filename);
  const isValidSingleFile =
    isZipContentFileSupported(filename) ||
    isPPTFile(filename) ||
    allowImageQuizHtmlToAnki ||
    isDocxFile(filename);

  if (isValidSingleFile) {
    const d = await PrepareDeck({
      name: filename,
      files: [{ name: filename, contents: fileContents }],
      settings: processUploadedPdf(filename, settings),
      noLimits: paying,
      workspace,
      onProgress,
      userId,
      anonymousPassId,
      aiGift,
      ...(boughtCredits === true ? { boughtCredits: true } : {}),
      requestId,
      knownGuids,
      uploadIdentity,
      crossFileDedup,
      cardLimit,
      remoteImageDownloads,
      siblingNames,
    });

    if (d) {
      cardsHeldBack = d.cardsHeldBack;
      const singleFilePackage = new Package(
        d.name,
        d.cardCount ?? 0,
        d.mcqCount ?? 0,
        d.mcqSkippedCount ?? 0,
        d.droppedImageCount ?? 0,
        d.emptyBackCount ?? 0,
        d.parsePath
      );
      singleFilePackage.overSplit = detectOverSplit(
        (d.deck ?? []).flatMap((deck) => deck.cards.map((card) => card.name))
      );
      // PrepareDeck scores inside whichever branch ran, because the Claude
      // branch returns deck: [] and scoring from `deck` out here would measure
      // nothing on every AI conversion.
      singleFilePackage.engine = d.engine;
      singleFilePackage.score = d.score;
      singleFilePackage.inducedRule = d.inducedRule;
      singleFilePackage.guidEntries = d.guidEntries;
      singleFilePackage.uploadIdentityStats = d.uploadIdentityStats;
      singleFilePackage.expiredNotionImageCount =
        d.expiredNotionImageCount ?? 0;
      singleFilePackage.missingLocalImageCount = d.missingLocalImageCount ?? 0;
      singleFilePackage.plainTextFallbackImageCount =
        d.plainTextFallbackImageCount ?? 0;
      singleFilePackage.pdfPageCount = d.pdfPageCount;
      singleFilePackage.pdfFallbackMode = d.pdfFallbackMode;
      singleFilePackage.coloredTextPageCount = d.coloredTextPageCount ?? 0;
      singleFilePackage.cherrySkippedCount = d.cherrySkippedCount ?? 0;
      singleFilePackage.foldedToggleCount = d.foldedToggleCount ?? 0;
      singleFilePackage.notionEmptyBackCount = d.notionEmptyBackCount ?? 0;
      singleFilePackage.blankBackCount = d.blankBackCount ?? 0;
      singleFilePackage.wordLayout = d.wordLayout;
      singleFilePackage.cardsLeftOut = d.cardsLeftOut ?? 0;
      singleFilePackage.apkgPath = d.apkgPath;
      packages.push(singleFilePackage);
      if (d.warning) warnings.push(d.warning);
      warnings.push(...(d.failedFileWarnings ?? []));
      emptyReason = d.emptyReason;
      rescueCandidates = d.rescueCandidates;
    }
  } else if (isCompressedFile(filename) || isCompressedFile(key)) {
    const result = await getPackagesFromZip(
      fileContents,
      paying,
      settings,
      workspace,
      onProgress,
      userId,
      {
        knownGuids,
        uploadIdentity,
        requestId,
        crossFileDedup,
        cardLimit,
        anonymousPassId,
        aiGift,
        ...(boughtCredits === true ? { boughtCredits: true } : {}),
        remoteImageDownloads,
      }
    );
    packages.push(...result.packages);
    if (result.warnings) warnings.push(...result.warnings);
    cardsHeldBack = result.cardsHeldBack;
    emptyReason = result.emptyReason;
    rescueCandidates = result.rescueCandidates;
  }

  return { packages, warnings, cardsHeldBack, emptyReason, rescueCandidates };
}

// Files in one upload are independent conversions, so they can run side by
// side. An upload that includes a zip stays sequential: each zip already
// converts its own decks in parallel under the per-worker Python cap and sizes
// its in-memory extraction for one archive at a time, so two zips at once would
// exceed both budgets. AI uploads share one dedup state across the concurrent
// files, which absorb their cards synchronously as each file lands.
function canConvertInParallel(files: UploadedFile[]): boolean {
  return (
    files.length > 1 &&
    !files.some(
      (file) =>
        isCompressedFile(file.originalname) ||
        isCompressedFile(file.key) ||
        hasUnknownExtension(file.originalname)
    )
  );
}

interface ConvertedUpload extends FileResult {
  apkgFiles: string[];
}

async function convertInSequence(
  files: UploadedFile[],
  workspace: Workspace,
  convert: (file: UploadedFile, ws: Workspace) => Promise<FileResult>
): Promise<FileResult[]> {
  if (files.length < 2) {
    return Promise.all(files.map((file) => convert(file, workspace)));
  }
  const finished: { result: FileResult; decksOnly: Workspace }[] = [];
  for (const file of files) {
    const result = await convert(file, workspace);
    const decksOnly = Workspace.subdir(workspace.location);
    await liftDecksToParent(workspace, decksOnly, result.packages);
    finished.push({ result, decksOnly });
  }
  for (const { result, decksOnly } of finished) {
    await liftDecksToParent(decksOnly, workspace, result.packages);
  }
  return finished.map(({ result }) => result);
}

// A credit-paid job may take one file's decks back out, so each file builds in
// its own workspace and is lifted up the way the parallel path does: a deck
// named like an earlier one gets a suffix instead of replacing it, and every
// file knows exactly which decks are its own.
async function convertInSequenceTrackingDecks(
  files: UploadedFile[],
  workspace: Workspace,
  convert: (file: UploadedFile, ws: Workspace) => Promise<FileResult>
): Promise<ConvertedUpload[]> {
  const results: ConvertedUpload[] = [];
  for (const file of files) {
    const fileWorkspace = Workspace.subdir(workspace.location);
    const result = await convert(file, fileWorkspace);
    const apkgFiles = await liftDecksToParent(
      fileWorkspace,
      workspace,
      result.packages
    );
    results.push({ ...result, apkgFiles });
  }
  return results;
}

// Each file gets its own workspace because CustomExporter writes
// deck_info.json at a fixed path. Decks are lifted back and results returned
// in upload order, so the output matches the sequential path. The first
// failure stops queued files from starting, and a restart outranks an
// ordinary failure so the upload is reported as interrupted.
async function convertInParallel(
  files: UploadedFile[],
  workspace: Workspace,
  convert: (file: UploadedFile, ws: Workspace) => Promise<FileResult>,
  concurrency: number
): Promise<ConvertedUpload[]> {
  const limit = pLimit(concurrency);
  const fileWorkspaces = files.map(() => Workspace.subdir(workspace.location));
  const failures = new Map<number, unknown>();
  const results = await Promise.all(
    files.map((file, index) =>
      limit(async (): Promise<FileResult | null> => {
        if (failures.size > 0) return null;
        try {
          return await convert(file, fileWorkspaces[index]);
        } catch (error) {
          failures.set(index, error);
          return null;
        }
      })
    )
  );
  if (failures.size > 0) {
    const inUploadOrder = [...failures.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, error]) => error);
    throw inUploadOrder.find(isWorkerTerminationError) ?? inUploadOrder[0];
  }
  const converted: ConvertedUpload[] = [];
  for (const [index, fileWorkspace] of fileWorkspaces.entries()) {
    const result = results[index];
    const apkgFiles = await liftDecksToParent(
      fileWorkspace,
      workspace,
      result?.packages
    );
    if (result != null) converted.push({ ...result, apkgFiles });
  }
  return converted;
}

// Only a job admitted on credits with no plan (the gift, bought credits or
// both), with the month's cards left as its limit, leaves files out.
function creditPaidJobMonthCardsLeft(
  funding: UploadCreditFunding,
  cardLimit: number | undefined
): number | null {
  return paidWithCredits(funding) && cardLimit != null ? cardLimit : null;
}

// The left-out files' decks are removed so they cannot be delivered.
async function keepCreditPaidJobWithinMonth(
  results: ConvertedUpload[],
  workspace: Workspace,
  monthCardsLeft: number
): Promise<FileResult[]> {
  const leftOut = filesLeftOutOfCreditPaidJob(results, monthCardsLeft);
  if (leftOut.length === 0) return results;
  for (const result of leftOut) {
    for (const apkg of result.apkgFiles) {
      await fs.promises.rm(path.join(workspace.location, apkg), {
        force: true,
      });
    }
  }
  console.info(
    '[ai-credits] left out files whose cards Claude did not make past the monthly limit',
    {
      leftOutFiles: leftOut.length,
      leftOutCards: leftOut.reduce(
        (sum, result) =>
          sum + result.packages.reduce((s, p) => s + (p.cardCount ?? 0), 0),
        0
      ),
      monthCardsLeft,
    }
  );
  return results.filter((result) => !leftOut.includes(result));
}

async function convertFiles(
  files: UploadedFile[],
  workspace: Workspace,
  convert: (file: UploadedFile, ws: Workspace) => Promise<FileResult>,
  concurrency: number,
  monthCardsLeft: number | null
): Promise<FileResult[]> {
  if (canConvertInParallel(files)) {
    const converted = await convertInParallel(
      files,
      workspace,
      convert,
      concurrency
    );
    return monthCardsLeft == null
      ? converted
      : keepCreditPaidJobWithinMonth(converted, workspace, monthCardsLeft);
  }
  if (monthCardsLeft == null) {
    return convertInSequence(files, workspace, convert);
  }
  return keepCreditPaidJobWithinMonth(
    await convertInSequenceTrackingDecks(files, workspace, convert),
    workspace,
    monthCardsLeft
  );
}

async function doGenerationWork(
  task: UploadGenerationTask,
  onProgress: (step: string) => void
): Promise<{
  packages: Package[];
  warnings: string[];
  cardFingerprints?: string[];
  cardsHeldBack?: number;
  emptyReason?: EmptyDeckReason;
  rescueCandidates?: RescueCandidate[];
}> {
  const {
    paying,
    files,
    settings,
    workspace,
    enqueuedAt,
    userId,
    anonymousPassId,
    aiGift,
    boughtCredits,
    knownGuids,
    uploadIdentity,
    existingCardFingerprints,
    requestId,
    cardLimit,
  } = task;
  let packages: Package[] = [];
  const warnings: string[] = [];
  let cardsHeldBack = 0;
  const emptyReasons: EmptyDeckReason[] = [];
  const rescueCandidateSets: RescueCandidate[][] = [];

  console.info('[upload] tempfile dwell', {
    dwellMs: Date.now() - enqueuedAt,
    fileCount: files.length,
  });

  const dedupeAcrossDecks = shouldDedupeAcrossDecks(
    paying,
    settings,
    files,
    userId
  );
  const crossFileDedup =
    shouldDedupeAcrossFiles(paying, settings, files) || dedupeAcrossDecks
      ? createCrossFileDedupState(existingCardFingerprints ?? [])
      : undefined;
  // A credit-paid job may start with no cards left this month. Cut to zero, a
  // file's deck would be empty, which the deck writer refuses, failing the job
  // after Claude spent the credits; built whole, it is left out of the job or
  // refused by the month's check instead.
  const parserCardLimit = cardLimit === 0 ? undefined : cardLimit;
  const remoteImageDownloads = createRemoteImageDownloader();
  // One file Claude could not make cards from does not sink the others: it is
  // named in a warning instead. An outage or a credit stop still fails the
  // upload, and so does every file failing, with the first file's reason.
  const skippedFailures = new Map<number, unknown>();
  const convert = async (
    upload: UploadedFile,
    fileWorkspace: Workspace
  ): Promise<FileResult> => {
    if (files.length < 2) return convertOne(upload, fileWorkspace);
    try {
      return await convertOne(upload, fileWorkspace);
    } catch (error) {
      if (error instanceof AiProviderUnavailableError) {
        console.info(
          '[upload] chosen AI provider refused a file, keeping the other files'
        );
        skippedFailures.set(files.indexOf(upload), error);
        return {
          packages: [],
          warnings: [
            AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
            aiFileFailedWarning(upload.originalname, 'stopped_early'),
          ],
        };
      }
      const reason = aiFileFailureReason(error);
      if (reason == null) throw error;
      skippedFailures.set(files.indexOf(upload), error);
      return {
        packages: [],
        warnings: [aiFileFailedWarning(upload.originalname, reason)],
      };
    }
  };
  const convertOne = (upload: UploadedFile, fileWorkspace: Workspace) => {
    const { file, contents } = asReadableUpload(
      upload,
      getFileContents(upload)
    );
    return processFile(
      file,
      contents,
      paying,
      settings,
      fileWorkspace,
      onProgress,
      userId,
      remoteImageDownloads,
      knownGuids,
      crossFileDedup,
      requestId,
      uploadIdentity,
      parserCardLimit,
      anonymousPassId,
      aiGift,
      boughtCredits,
      files
        .filter((other) => other !== upload)
        .map((other) => other.originalname)
    );
  };
  const concurrency =
    crossFileDedup == null ? resolvePerWorkerPythonCap() : AI_FILE_CONCURRENCY;
  const results = await convertFiles(
    files,
    workspace,
    convert,
    concurrency,
    creditPaidJobMonthCardsLeft({ aiGift, boughtCredits }, cardLimit)
  );

  for (const result of results) {
    packages = packages.concat(result.packages);
    warnings.push(...result.warnings);
    cardsHeldBack += result.cardsHeldBack ?? 0;
    if (result.emptyReason != null) emptyReasons.push(result.emptyReason);
    if (result.rescueCandidates != null) {
      rescueCandidateSets.push(result.rescueCandidates);
    }
  }

  // A skipped file and no cards from the rest: the first skipped file, in
  // upload order, answers the upload, as it would have before the skip.
  const cardsMade = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
  if (skippedFailures.size > 0 && cardsMade === 0) {
    throw [...skippedFailures.entries()].sort(([a], [b]) => a - b)[0][1];
  }

  // Only report a reason when the whole upload produced no cards. A reason from
  // one empty file in an otherwise successful upload would mislabel a success.
  const totalCards = packages.reduce((sum, p) => sum + (p.cardCount ?? 0), 0);
  const emptyReason =
    totalCards === 0 && emptyReasons.length > 0
      ? mostSpecificEmptyReason(emptyReasons)
      : undefined;
  const mergedRescue = mergeRescueCandidates(rescueCandidateSets);
  const rescueCandidates =
    totalCards === 0 && mergedRescue.length > 0 ? mergedRescue : undefined;

  const reportsCrossDeck =
    crossFileDedup != null && crossFileDedup.historicalKeys.size > 0;
  if (
    crossFileDedup &&
    (crossFileDedup.filesProcessed >= 2 || reportsCrossDeck)
  ) {
    track('ai_conversion_completed', {
      userId,
      props: {
        source_file_count: crossFileDedup.filesProcessed,
        cross_file_duplicates_suppressed: crossFileDedup.suppressed,
        cross_deck_duplicates_suppressed: crossFileDedup.crossDeckSuppressed,
        historical_cards_considered: crossFileDedup.historicalKeys.size,
      },
    });
  }

  const cardFingerprints =
    dedupeAcrossDecks && crossFileDedup
      ? collectNewFingerprints(crossFileDedup)
      : undefined;

  return {
    packages,
    warnings,
    cardFingerprints,
    cardsHeldBack: cardLimit != null ? cardsHeldBack : undefined,
    emptyReason,
    rescueCandidates,
  };
}

// ECONNRESET and ECONNABORTED read as a client hanging up downstream, which
// would hide a worker-side network fault from ops; they cross without fields.
const CLIENT_ABORT_CODES = new Set(['ECONNRESET', 'ECONNABORTED']);

// A filesystem or OS error (ENOENT, EACCES, ENOSPC) is told apart from a
// deliberate coded error by its numeric errno; only those two fields cross,
// so ErrorHandler can still answer it as our fault (#5144).
export function systemErrorOf(
  err: unknown
): { code: string; errno: number } | undefined {
  const { code, errno } = (err ?? {}) as { code?: unknown; errno?: unknown };
  if (
    typeof code === 'string' &&
    typeof errno === 'number' &&
    !CLIENT_ABORT_CODES.has(code)
  ) {
    return { code, errno };
  }
  return undefined;
}

// The deck writer's exit code and output explain a crash; the parent logs them,
// so the output crosses already redacted.
function pythonExitOf(err: unknown): UploadGenerationFailure['python'] {
  if (!(err instanceof PythonExitError)) return undefined;
  return {
    kind: err.kind,
    code: err.code,
    rawOutput: scrubPythonRawOutputTail(err.rawOutput),
  };
}

// A job row is what Cancel in My decks deletes, so a conversion run for a job
// reads it before each Claude call; a conversion without one cannot be cancelled.
function generationWorkOf(
  task: UploadGenerationTask,
  onProgress: (step: string) => void
) {
  const job = task.cancelWithJob;
  if (job == null) return doGenerationWork(task, onProgress);
  const jobCancelled = createJobCancelReader(getDatabase());
  return runCancellableConversion(
    { jobRowId: job.jobRowId, cancelled: () => jobCancelled(job) },
    () => doGenerationWork(task, onProgress)
  );
}

export async function runUploadGenerationInWorker(
  task: UploadGenerationTask,
  onProgress: (step: string) => void = () => {}
): Promise<UploadGenerationResult> {
  try {
    const {
      packages,
      warnings,
      cardFingerprints,
      cardsHeldBack,
      emptyReason,
      rescueCandidates,
    } = await generationWorkOf(task, onProgress);
    return {
      ok: true,
      packages,
      warnings,
      cardFingerprints,
      cardsHeldBack,
      emptyReason,
      rescueCandidates,
    };
  } catch (err) {
    return {
      ok: false,
      error: {
        message: err instanceof Error ? err.message : String(err),
        name: err instanceof Error ? err.name : undefined,
        stack: err instanceof Error ? err.stack : undefined,
        systemError: systemErrorOf(err),
        python: pythonExitOf(err),
        sourceFormat:
          err instanceof EmptyDeckError ? err.sourceFormat : undefined,
        reason: err instanceof EmptyDeckError ? err.reason : undefined,
        rescueCandidates:
          err instanceof EmptyDeckError ? err.rescueCandidates : undefined,
        wordLayoutChoice:
          err instanceof WordLayoutChoiceError ? err.choice : undefined,
        claudeApiError: isClaudeApiError(err) || undefined,
      },
    };
  } finally {
    // A credit-paid stop this job did not report must not reach the next job
    // of the account in this child.
    takeCreditPaidStop(task.userId);
    // A job that made billable Claude calls and then failed still recorded
    // ai_usage_recorded rows; drain them on both the success and error paths
    // before the child is reused or torn down so that spend is never lost.
    try {
      await getEventsSink().flushDurable();
    } catch (flushError) {
      console.error(
        '[uploads] durable spend flush on worker exit failed',
        flushError
      );
    }
  }
}
