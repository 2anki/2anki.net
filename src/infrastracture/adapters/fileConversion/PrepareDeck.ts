import getDeckFilename from '../../../lib/anki/getDeckFilename';
import type { RescueCandidate } from '../../../types/RescueCandidate';
import type { IssuedCardGuid } from '../../../lib/anki/guidLedgerTypes';
import type { EmptyDeckReason } from '../../../usecases/jobs/EmptyDeckError';
import {
  DeckParser,
  DeckParserInput,
  UploadIdentityContext,
  UploadIdentityStats,
} from '../../../lib/parser/DeckParser';
import Deck from '../../../lib/parser/Deck';
import { withoutConvertedExtension } from '../../../lib/parser/helpers/convertedDeckName';
import {
  isCSVFile,
  isHTMLFile,
  isImageFile,
  isMarkdownFile,
  isPDFFile,
  isPlainText,
  isPPTFile,
  isPptxFile,
  isXLSXFile,
  isDocxFile,
  isHiddenFileOrDirectory,
} from '../../../lib/storage/checks';
import { convertPPTToPDF } from './ConvertPPTToPDF';
import { convertImageToHTML } from './convertImageToHTML';
import {
  uploadAiSubjectOf,
  assertAiProviderChoiceBuilt,
  resolveCardModelProvider,
} from '../../../lib/claude/providers/resolveCardModelProvider';
import type { CardModelProvider } from '../../../lib/claude/providers/CardModelProvider';
import {
  convertPDFToImages,
  PDF_FREE_MAX_PAGES,
  renderPdfPageImages,
} from './convertPDFToImages';
import { extractPptxSourceUnits } from '../../../lib/parser/sourceUnits/extractPptxSourceUnits';
import type { SlideUnit } from '../../../lib/parser/sourceUnits/extractPptxSourceUnits';
import {
  combineSlidesIntoHTML,
  combineSlidesWithChromeIntoHTML,
} from '../../../lib/pdf/combineSlidesIntoHTML';
import {
  ConvertPdfTextToHtmlAutoResult,
  convertPdfTextToHtml,
  convertPdfTextToHtmlAuto,
  LoadPdfImages,
  PdfHtmlImage,
  PdfPageCards,
} from './convertPdfTextToHtml';
import { extractPdfImages } from '../../../lib/pdf/extractPdfImages';
import {
  AiCreditsExhaustedError,
  getAiBudgetStatus,
} from '../../../lib/claude/aiSpendGuard';
import {
  AI_CREDITS_EXHAUSTED_WARNING_CODE,
  AI_CREDITS_PARTIAL_SLOW_WARNING_CODE,
  AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
  AI_CREDITS_PARTIAL_WARNING_CODE,
  includesAiCreditsWarning,
} from '../../../lib/claude/aiCredits/uploadWarning';
import { AiProviderStoppedError } from '../../../lib/claude/providers/AiProviderUnavailableError';
import {
  takeCreditPaidStop,
  type CreditPaidStop,
} from '../../../lib/claude/aiSpendGuard';
import { buildPdfPasswordSentinel } from '../../../lib/pdf/pdfPasswordSentinel';
import { popplerTruncatesPassword } from '../../../lib/pdf/convertPage';
import {
  buildPdfFallbackChoiceSentinel,
  type PdfFallbackChoice,
  type PdfFallbackReason,
} from '../../../lib/pdf/pdfFallbackChoice';
import type { PageImageCardMode } from '../../../lib/pdf/combineIntoHTML';
import { convertXLSXToHTML } from './convertXLSXToHTML';
import { convertDocxToHTML } from './convertDocxToHTML';
import { pairWordQuestionParagraphs } from './pairWordQuestionParagraphs';
import { markWordTableHeaderRows } from './markWordTableHeaderRows';
import {
  fillsTheBacks,
  forcedWordHtml,
  wordLayoutDryRun,
  yieldsToLabels,
} from './resolveWordLayout';
import {
  WordLayoutChoiceError,
  type AppliedWordLayout,
} from '../../../lib/upload/wordLayoutChoice';
import type { WordLayoutRule } from '../../../types/RescueCandidate';
import { refuseWordDocumentTooLong } from './wordDocumentTooLong';
import {
  aiFileFailedWarning,
  aiFileFailureReason,
} from '../../../lib/claude/aiFileFailure';
import { createWorkspaceDocxImageMediaSink } from './docxImageMediaSink';
import {
  generateDeckInfo,
  AiCreditsTrippedWithSalvage,
  ClaudeRefusalError,
  DeckInfo,
  CrossFileDedupState,
  createCrossFileDedupState,
  absorbFileIntoCrossFileDedup,
  buildTopUpInstruction,
  countOfferedImagesNotUsed,
  getAnthropicClient,
} from '../../../lib/claude/ClaudeService';
import { getConversionResultCache } from '../../../data_layer/ConversionResultCacheRepository';
import {
  scoreCandidateDeck,
  type DeckScore,
} from '../../../lib/parser/scoreCandidateDeck';
import type { ConversionEngine } from '../../../lib/parser/conversionEngine';
import type { InducedRescue } from '../../../lib/parser/induction/candidateRules';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import Workspace from '../../../lib/parser/WorkSpace';
import { TagWorkBudget } from '../../../lib/parser/htmlTooLargeToParse';
import fs from 'node:fs';
import path from 'path';
import {
  logFileLabel,
  summarizeFileNames,
} from '../../../lib/logging/logFileLabel';
import { writeWorkspaceFile } from './writeWorkspaceFile';
import { capFileNameBytes } from '../../../lib/getSafeFilename';
import { writePdfImageFallbackMarker } from './pdfImageFallbackMarker';
import { mediaFilesForHtmlFile } from './mediaFilesForHtmlFile';
import { isResourceForkEntry } from './documentStructureCensus';
import { pagePairsSuppressesAi } from './pagePairsSuppressesAi';
import { track } from '../../../services/events/track';
import { withDeckStyle } from '../../../lib/parser/buildDeckStyle';
import { withUserNoteTypes } from '../../../lib/claude/withUserNoteTypes';
import { AI_FILE_CONCURRENCY } from '../../../lib/claude/aiFileConcurrency';
import { paidWithCredits } from '../../../lib/claude/aiCredits/creditPaidUpload/creditPaidUpload';

const HTML_GENERATION_CONCURRENCY = AI_FILE_CONCURRENCY;

// Bound how many files convert at once. An unbounded Promise.all over a
// large image/PDF deck holds every converter's working memory (base64 copies,
// pdf→image buffers) resident simultaneously, which is a heap-OOM path on a big
// upload (#3709). Order is preserved by mapWithConcurrency's indexed writes.
const FILE_CONVERSION_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let cursor = 0;
  const runnerCount = Math.min(concurrency, items.length);
  const runNext = async (): Promise<void> => {
    const index = cursor++;
    if (index >= items.length) return;
    results[index] = await worker(items[index], index);
    return runNext();
  };
  await Promise.all(Array.from({ length: runnerCount }, runNext));
  return results;
}

// Upload card identity only applies to formats whose card fronts are stable
// enough to key on: markdown, plain HTML, CSV and xlsx. PDF text extraction and
// AI-generated fronts are non-deterministic, and Notion exports keep the
// block-id path, so those never opt in. Absence of the context is the safe
// default — the parser skips the whole path.
function eligibleUploadIdentity(
  input: DeckParserInput
): UploadIdentityContext | undefined {
  if (input.uploadIdentity == null) {
    return undefined;
  }
  const name = input.name;
  const eligible =
    isMarkdownFile(name) ||
    isHTMLFile(name) ||
    isXLSXFile(name) ||
    Boolean(isCSVFile(name));
  return eligible ? input.uploadIdentity : undefined;
}

function newDeckParser(
  input: DeckParserInput,
  allFiles: DeckParserInput['files']
): DeckParser {
  return new DeckParser({
    ...input,
    files: allFiles,
    uploadIdentity: eligibleUploadIdentity(input),
  });
}

// The parser always holds a zeroed stats object; only surface it when the
// identity path actually ran, so a signed-in PDF or Notion export upload does
// not emit a noisy all-zero upload_identity_replayed event.
function uploadIdentityStatsFor(
  input: DeckParserInput,
  parser: DeckParser
): UploadIdentityStats | undefined {
  return eligibleUploadIdentity(input) == null
    ? undefined
    : parser.uploadIdentityStats;
}

function readsContentsFromDisk(file: DeckParserInput['files'][number]) {
  return (
    typeof Object.getOwnPropertyDescriptor(file, 'contents')?.get === 'function'
  );
}

function dedupeFilesByName(
  files: DeckParserInput['files']
): DeckParserInput['files'] {
  const seen = new Set<string>();
  return files.filter((file) => {
    if (seen.has(file.name)) return false;
    seen.add(file.name);
    return true;
  });
}

interface PrepareDeckResult {
  name: string;
  apkg: Buffer;
  apkgPath?: string;
  deck: Deck[];
  cardCount: number;
  // One entry per file of several that Claude made no cards from.
  failedFileWarnings?: string[];
  cardsHeldBack?: number;
  cardsLeftOut?: number;
  mcqCount: number;
  mcqSkippedCount: number;
  cherrySkippedCount?: number;
  foldedToggleCount?: number;
  notionEmptyBackCount?: number;
  blankBackCount?: number;
  warning?: string;
  droppedImageCount: number;
  coloredTextPageCount: number;
  expiredNotionImageCount: number;
  missingLocalImageCount: number;
  plainTextFallbackImageCount: number;
  emptyBackCount: number;
  parsePath?: string;
  engine?: ConversionEngine;
  score?: DeckScore;
  inducedRule?: InducedRescue;
  guidEntries?: IssuedCardGuid[];
  uploadIdentityStats?: UploadIdentityStats;
  pdfPageCount?: number;
  pdfFallbackMode?: 'pairs' | 'single';
  emptyReason?: EmptyDeckReason;
  rescueCandidates?: RescueCandidate[];
  wordLayout?: AppliedWordLayout;
}

function pdfFallbackModeOf(
  convertedFiles: ConvertedFile[]
): 'pairs' | 'single' | undefined {
  const modes = convertedFiles.flatMap((f) =>
    f.pdfFallbackMode == null ? [] : [f.pdfFallbackMode]
  );
  if (modes.length === 0) return undefined;
  return modes.includes('single') ? 'single' : 'pairs';
}

function sumPdfPageCount(convertedFiles: ConvertedFile[]): number | undefined {
  const total = convertedFiles.reduce(
    (sum, f) => sum + (f.pdfPageCount ?? 0),
    0
  );
  return total > 0 ? total : undefined;
}

// A rejected rescue must not ride a deck that still shipped through a later
// stage (the fallback parser). When cards shipped, the induction is not what
// produced them, so the row records as a normal shipped deck; the rejected
// rescue only travels when the deck it judged is the one that ships (empty).
function shippedInducedRule(
  induced: InducedRescue | undefined,
  cardCount: number
): InducedRescue | undefined {
  if (induced?.outcome === 'rescue_rejected' && cardCount > 0) {
    return undefined;
  }
  return induced;
}

// One coded warning per deck; UploadService turns the code into copy. The
// markdown heuristic outranks stray cloze markup because it questions the
// whole deck, not a handful of cards.
export function parserWarning(parser: {
  usedHeuristic: boolean;
  strayClozeCount: number;
}): string | undefined {
  if (parser.usedHeuristic) return 'markdown-heuristic';
  if (parser.strayClozeCount > 0)
    return `stray-cloze:${parser.strayClozeCount}`;
  return undefined;
}

// Shared across a single upload's file conversions. `exhausted` is the
// start-of-conversion pre-check verdict (at zero → skip the AI vision branches
// from the start); `tripped` is set when the always-on per-call guard fires
// mid-run so the caller attaches the credits warning. Both drive the same
// warning code — the deck ships, the job never fails.
interface AiConversionState {
  exhausted: boolean;
  tripped: boolean;
  declined?: ClaudeRefusalError;
  providerRefusal?: AiProviderStoppedError;
  photosRead: number;
  imageProvider?: CardModelProvider;
}

function readsImageQuiz(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  ai: AiConversionState
): boolean {
  return (
    isImageFile(file.name) &&
    input.settings.imageQuizHtmlToAnki &&
    input.noLimits === true &&
    !ai.exhausted
  );
}

async function conversionStateFor(
  input: DeckParserInput,
  files: DeckParserInput['files'],
  exhausted: boolean
): Promise<AiConversionState> {
  const ai: AiConversionState = { exhausted, tripped: false, photosRead: 0 };
  if (files.some((file) => readsImageQuiz(file, input, ai))) {
    ai.imageProvider = await resolveCardModelProvider(
      uploadAiSubjectOf(input.userId ?? null, input.settings.agreedAiProvider),
      getAnthropicClient()
    );
  }
  return ai;
}

// A mid-run guard trip inside a vision/quiz conversion skips that file and flags
// the credits warning rather than failing the whole upload. An image Claude
// declines is left out like an image it found nothing in, so the rest of a zip
// still ships; any other error propagates.
async function runVisionConversion(
  ai: AiConversionState,
  produce: () => Promise<ConvertedFile>
): Promise<ConvertedFile | null> {
  if (ai.providerRefusal != null) return null;
  try {
    const converted = await produce();
    ai.photosRead += 1;
    return converted;
  } catch (error) {
    if (error instanceof AiCreditsExhaustedError) {
      ai.tripped = true;
      return null;
    }
    if (error instanceof AiProviderStoppedError) {
      ai.providerRefusal = error;
      return null;
    }
    if (error instanceof ClaudeRefusalError) {
      console.warn('[PrepareDeck] Claude declined an image; leaving it out');
      ai.declined = error;
      return null;
    }
    throw error;
  }
}

// The start-of-conversion pre-check decided the early fallback: when exhausted,
// the AI vision branches are skipped and the file goes to the standard parser.
// The per-call guard inside every Claude call is never disabled, so a mid-job
// balance dip trips it; the vision/quiz branches catch that, skip the file, and
// flag the credits warning rather than failing the whole conversion.
async function convertFile(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  ai: AiConversionState
): Promise<ConvertedFile | null> {
  if (!readsContentsFromDisk(file) && !file.contents) return null;

  console.info('[PrepareDeck] convertFile start', {
    file: logFileLabel(file.name),
  });

  const t0 = Date.now();

  if (isXLSXFile(file.name)) {
    const result = {
      name: `${file.name}.html`,
      contents: Buffer.from(
        convertXLSXToHTML(file.contents as Buffer, file.name)
      ),
    };
    console.log('[PrepareDeck] convertFile xlsx', {
      file: file.name,
      durationMs: Date.now() - t0,
      htmlBytes: result.contents.length,
    });
    return result;
  }

  if (isDocxFile(file.name)) {
    const docxBytes = file.contents as Buffer;
    refuseWordDocumentTooLong(docxBytes);
    const mediaSink = createWorkspaceDocxImageMediaSink(
      input.workspace.location
    );
    // Record what the sink writes: the flat hash-named images never match the
    // <html-base>/ media convention, so without carrying them as extraFiles
    // the AI branch converts DOCX text without its images (#3946).
    const writtenImages: PdfHtmlImage[] = [];
    const recordingSink: typeof mediaSink = {
      write(bytes, contentType) {
        const fileName = mediaSink.write(bytes, contentType);
        writtenImages.push({ name: fileName, contents: bytes });
        return fileName;
      },
    };
    const overlappingClozeOff = input.settings.overlappingCloze === 'off';
    const html = await convertDocxToHTML(docxBytes, recordingSink, {
      bulletFanOut: overlappingClozeOff,
      strikethroughBecomesTag: input.settings.useTags,
    });
    const parserHtml = markWordTableHeaderRows(html);
    const pairedHtml = overlappingClozeOff
      ? pairWordQuestionParagraphs(parserHtml)
      : parserHtml;
    const result: ConvertedFile = {
      name: `${file.name}.html`,
      contents: Buffer.from(html),
      parserContents: pairedHtml === html ? undefined : Buffer.from(pairedHtml),
      wordHtml: overlappingClozeOff ? parserHtml : undefined,
      extraFiles: writtenImages.length > 0 ? writtenImages : undefined,
    };
    console.log('[PrepareDeck] convertFile docx', {
      file: file.name,
      imageCount: writtenImages.length,
      markedTableHeaderRows: parserHtml !== html,
      pairedQuestionParagraphs: pairedHtml !== parserHtml,
      durationMs: Date.now() - t0,
    });
    return result;
  }

  if (readsImageQuiz(file, input, ai)) {
    return runVisionConversion(ai, async () => {
      const result = {
        name: `${file.name}.html`,
        contents: await convertImageToHTML(
          (file.contents as Buffer).toString('base64'),
          {
            userId: input.userId ?? null,
            agreedAiProvider: input.settings.agreedAiProvider,
            anonymousPassId: input.anonymousPassId ?? null,
            requestId: input.requestId,
            aiGift: input.aiGift ?? null,
            boughtCredits: input.boughtCredits === true,
          },
          ai.imageProvider
        ),
      };
      console.log('[PrepareDeck] convertFile image', {
        file: file.name,
        durationMs: Date.now() - t0,
      });
      return result;
    });
  }

  if (!isPDFFile(file.name) && !isPPTFile(file.name)) return null;

  if (isPPTFile(file.name)) {
    const pptBytes = file.contents as Buffer;
    const pdContents = await convertPPTToPDF(
      file.name,
      pptBytes,
      input.workspace
    );
    const slides = isPptxFile(file.name)
      ? readSlidesOrFallBack(file.name, pptBytes)
      : [];
    if (slides.some(hasSlideText)) {
      return convertSlidesToTextCards(file, input, pdContents, slides, t0);
    }
    const result: ConvertedFile = {
      name: `${file.name}.html`,
      contents: Buffer.from(
        await convertPDFToImages({
          name: file.name,
          workspace: input.workspace,
          noLimits: input.noLimits,
          contents: pdContents,
          settings: input.settings,
        })
      ),
      imageFallback: true,
    };
    console.log('[PrepareDeck] convertFile ppt→pdf→images', {
      file: file.name,
      durationMs: Date.now() - t0,
    });
    return result;
  }

  if (isPDFFile(file.name) && input.settings.processPDFs !== false) {
    if (input.settings.pdfPagePairs) {
      return convertPdfByPagePairs(file, input, t0);
    }
    if (input.settings.pdfExtractText) {
      return convertPdfByManualTextFlag(file, input, t0);
    }
    return convertPdfByAutoDetection(file, input, ai, t0);
  }

  return null;
}

// LibreOffice already accepted the file; a zip the extractor cannot read
// (renamed .ppt, zip64, over budget) falls back to the page-pair path instead
// of failing an upload that used to convert.
function readSlidesOrFallBack(fileName: string, contents: Buffer): SlideUnit[] {
  try {
    return extractPptxSourceUnits(contents);
  } catch (error) {
    console.warn('[PrepareDeck] could not read pptx slide text, using pages', {
      file: fileName,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function hasSlideText(slide: SlideUnit): boolean {
  return (
    slide.title !== '' ||
    slide.paragraphs.length > 0 ||
    slide.chromeParagraphs.length > 0 ||
    slide.speakerNotes !== ''
  );
}

// Text-first slides: the title asks, the body and notes answer, and the
// rendered slide rides on the back so diagrams survive. The blind page
// pairing stays only for decks with no text at all and for binary .ppt.
async function convertSlidesToTextCards(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  pdfContents: Buffer,
  slides: SlideUnit[],
  t0: number
): Promise<ConvertedFile> {
  const rendered =
    input.settings.processPDFs === false
      ? { imagePaths: [], title: file.name }
      : await renderPdfPageImages({
          name: file.name,
          workspace: input.workspace,
          noLimits: input.noLimits,
          contents: pdfContents,
          settings: input.settings,
        });
  if (
    rendered.imagePaths.length > 0 &&
    rendered.imagePaths.length !== slides.length
  ) {
    console.warn('[PrepareDeck] pptx slide count differs from rendered pages', {
      file: file.name,
      slides: slides.length,
      pages: rendered.imagePaths.length,
    });
  }
  // A slide image can stand in for chrome on a card's front only if it reaches
  // the card. The parser embeds images only when embedImages is set, so
  // without it the deck converts as it did before chrome detection.
  const combineSlides = input.settings.embedImages
    ? combineSlidesIntoHTML
    : combineSlidesWithChromeIntoHTML;
  const html = combineSlides(
    slides,
    rendered.imagePaths,
    rendered.title,
    input.workspace.location
  );
  // The AI branch only sees media it is handed as extraFiles (the DOCX path
  // learned this in #3946), so the rendered slides travel with the HTML. Each
  // is named the way its src decodes, through UTF-8 as Node writes the file,
  // so a lone surrogate in the upload's name reads as U+FFFD on both sides.
  const slideImages: PdfHtmlImage[] = await Promise.all(
    rendered.imagePaths.map(async (imagePath) => ({
      name: Buffer.from(path.relative(input.workspace.location, imagePath))
        .toString('utf8')
        .replaceAll('\\', '/'),
      contents: await fs.promises.readFile(imagePath),
    }))
  );
  console.log('[PrepareDeck] convertFile pptx→text cards', {
    file: file.name,
    slideCount: slides.length,
    imageCount: slideImages.length,
    durationMs: Date.now() - t0,
  });
  return {
    name: `${file.name}.html`,
    contents: Buffer.from(html),
    extraFiles: slideImages.length > 0 ? slideImages : undefined,
  };
}

interface ConvertedFile {
  name: string;
  contents: Buffer | string;
  parserContents?: Buffer;
  wordHtml?: string;
  size?: number;
  imageFallback?: boolean;
  droppedImageCount?: number;
  coloredTextPageCount?: number;
  extraFiles?: PdfHtmlImage[];
  pdfPageCount?: number;
  pdfFallbackMode?: 'pairs' | 'single';
}

function sumColoredTextPages(convertedFiles: ConvertedFile[]): number {
  return convertedFiles.reduce(
    (sum, f) => sum + (f.coloredTextPageCount ?? 0),
    0
  );
}

// Embedded-figure extraction is opt-out via the same embed-images CardOption
// that governs every other image path; the loader is handed to the converter
// so only a committed text-path conversion pays for the pdfimages run.
function pdfImageLoader(
  file: DeckParserInput['files'][number],
  input: DeckParserInput
): LoadPdfImages | undefined {
  if (!input.settings.embedImages) return undefined;
  return () => extractPdfImages(file.contents as Buffer);
}

// A locked PDF asks for its password here too: page pairs skip the text
// path, which is where every other PDF finds out it is locked. A password
// longer than poppler reads is not called wrong: the person gets the locked-PDF
// answer that asks for an unlocked copy instead.
async function convertPdfPagesToImagesFile(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  pageMode: PageImageCardMode = 'pairs'
): Promise<ConvertedFile> {
  const html = await convertPDFToImages({
    name: file.name,
    workspace: input.workspace,
    noLimits: input.noLimits,
    contents: file.contents as Buffer,
    settings: input.settings,
    pageMode,
    credential: input.pdfCredential,
  }).catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.message.startsWith('pdfinfo_password')
    ) {
      if (popplerTruncatesPassword(input.pdfCredential)) {
        throw new Error('pdfinfo_password_too_long');
      }
      throw new Error(buildPdfPasswordSentinel(file.name));
    }
    throw error;
  });
  return {
    name: `${file.name}.html`,
    contents: Buffer.from(html),
    imageFallback: true,
    droppedImageCount: input.settings.embedImages
      ? 0
      : (html.match(/<img /g) ?? []).length,
  };
}

// A PDF with no usable text becomes page images. The upload page asks which
// kind of cards the person wants ('ask'); everything else keeps page pairs.
async function convertPdfFallbackToImages(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  choice: PdfFallbackChoice
): Promise<ConvertedFile> {
  const mode = input.settings.pdfFallback;
  if (mode === 'ask') {
    throw new Error(buildPdfFallbackChoiceSentinel(choice));
  }
  const imagesFile = await convertPdfPagesToImagesFile(file, input, mode);
  return { ...imagesFile, pdfFallbackMode: mode };
}

function fallbackReason(result: {
  isDrmLocked: boolean;
  overSplit: boolean;
}): PdfFallbackReason {
  if (result.isDrmLocked) return 'locked';
  return result.overSplit ? 'over_split' : 'no_text';
}

async function convertPdfByPagePairs(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  t0: number
) {
  console.log('[PrepareDeck] convertFile pdf→images (page-pairs opt-in)', {
    file: file.name,
    durationMs: Date.now() - t0,
  });
  return convertPdfPagesToImagesFile(file, input);
}

async function convertPdfByManualTextFlag(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  t0: number
) {
  const textResult = await convertPdfTextToHtml(
    file.contents as Buffer,
    file.name,
    input.pdfCredential,
    pdfImageLoader(file, input)
  );

  if (textResult.needsCredential) {
    throw new Error(buildPdfPasswordSentinel(file.name));
  }

  if (
    !textResult.isDrmLocked &&
    textResult.cardCount > 0 &&
    !textResult.overSplit
  ) {
    console.log('[PrepareDeck] convertFile pdf→text→html', {
      file: file.name,
      cardCount: textResult.cardCount,
      pageCardCount: textResult.pageCards?.cardCount,
      durationMs: Date.now() - t0,
    });
    return {
      name: `${file.name}.html`,
      contents: Buffer.from(textResult.html),
      parserContents: pageCardsContents(textResult.pageCards),
      droppedImageCount: textResult.droppedImageCount,
      coloredTextPageCount: textResult.coloredTextPageCount,
      extraFiles: textResult.images,
    };
  }

  console.log('[PrepareDeck] convertFile pdf→images (text fallback)', {
    file: file.name,
    isDrmLocked: textResult.isDrmLocked,
    overSplit: textResult.overSplit,
    cardCount: textResult.cardCount,
    durationMs: Date.now() - t0,
  });
  return convertPdfFallbackToImages(file, input, {
    reason: fallbackReason(textResult),
    pageCount: 0,
  });
}

function pageCardsContents(
  pageCards: PdfPageCards | undefined
): Buffer | undefined {
  return pageCards == null ? undefined : Buffer.from(pageCards.html);
}

function parserBuildsDeck(
  input: DeckParserInput,
  ai: AiConversionState
): boolean {
  return !(
    input.settings.claudeAIFlashcards &&
    claudeCardsAllowed(input) &&
    !ai.exhausted
  );
}

function headinglessTextCards(
  result: ConvertPdfTextToHtmlAutoResult,
  input: DeckParserInput,
  ai: AiConversionState
): PdfPageCards | undefined {
  if (
    !result.isTextShaped ||
    result.overSplit ||
    result.cardCount > 0 ||
    result.pageCards == null ||
    !parserBuildsDeck(input, ai)
  ) {
    return undefined;
  }
  if (!input.noLimits && result.pageCount > PDF_FREE_MAX_PAGES) {
    return undefined;
  }
  return result.pageCards;
}

async function convertPdfByAutoDetection(
  file: DeckParserInput['files'][number],
  input: DeckParserInput,
  ai: AiConversionState,
  t0: number
) {
  const autoResult = await convertPdfTextToHtmlAuto(
    file.contents as Buffer,
    file.name,
    input.pdfCredential,
    pdfImageLoader(file, input)
  );

  if (autoResult.needsCredential) {
    throw new Error(buildPdfPasswordSentinel(file.name));
  }

  const cardsPerPage =
    Math.round(
      (autoResult.cardCount / Math.max(autoResult.pageCount, 1)) * 10
    ) / 10;

  if (
    autoResult.isTextShaped &&
    autoResult.cardCount > 0 &&
    !autoResult.overSplit
  ) {
    console.log('[PrepareDeck] convertFile pdf→text→html (auto)', {
      file: file.name,
      cardCount: autoResult.cardCount,
      pageCardCount: autoResult.pageCards?.cardCount,
      pageCount: autoResult.pageCount,
      cardsPerPage,
      durationMs: Date.now() - t0,
    });
    return {
      name: `${file.name}.html`,
      contents: Buffer.from(autoResult.html),
      parserContents: pageCardsContents(autoResult.pageCards),
      droppedImageCount: autoResult.droppedImageCount,
      coloredTextPageCount: autoResult.coloredTextPageCount,
      extraFiles: autoResult.images,
      pdfPageCount: autoResult.pageCount,
    };
  }

  const pageCards = headinglessTextCards(autoResult, input, ai);
  if (pageCards != null) {
    console.info('[PrepareDeck] convertFile pdf→text→html (auto, page cards)', {
      file: logFileLabel(file.name),
      cardCount: 0,
      pageCardCount: pageCards.cardCount,
      pageCount: autoResult.pageCount,
      durationMs: Date.now() - t0,
    });
    return {
      name: `${file.name}.html`,
      contents: Buffer.from(pageCards.html),
      droppedImageCount: autoResult.droppedImageCount,
      coloredTextPageCount: autoResult.coloredTextPageCount,
      extraFiles: autoResult.images,
      pdfPageCount: autoResult.pageCount,
    };
  }

  console.log('[PrepareDeck] convertFile pdf→images (auto fallback)', {
    file: file.name,
    isTextShaped: autoResult.isTextShaped,
    isDrmLocked: autoResult.isDrmLocked,
    overSplit: autoResult.overSplit,
    cardCount: autoResult.cardCount,
    pageCount: autoResult.pageCount,
    cardsPerPage,
    durationMs: Date.now() - t0,
  });
  const imagesFile = await convertPdfFallbackToImages(file, input, {
    reason: fallbackReason(autoResult),
    pageCount: autoResult.pageCount,
  });
  return { ...imagesFile, pdfPageCount: autoResult.pageCount };
}

// Both build paths must hand the parser the same file set: the originals, the
// converted HTML, and any figure images the converters extracted (extraFiles).
// The batched zip path once dropped the extracted images, so PDF figures went
// missing from decks only when the upload was large enough to batch (#4054).
export function assembleParserFiles(
  files: DeckParserInput['files'],
  convertedFiles: ConvertedFile[]
): DeckParserInput['files'] {
  const extractedImages = convertedFiles.flatMap((f) => f.extraFiles ?? []);
  return [...files, ...convertedFiles, ...extractedImages];
}

// Claude reads a Word file as it converted; only a parser build reads the
// question and answer pairs, so a Claude run that makes no cards (or never
// starts) still gets them from the parser.
function withParserContents(
  allFiles: DeckParserInput['files'],
  convertedFiles: ConvertedFile[]
): DeckParserInput['files'] {
  const paired = new Map<unknown, Buffer>();
  for (const file of convertedFiles) {
    if (file.parserContents != null) paired.set(file, file.parserContents);
  }
  if (paired.size === 0) return allFiles;
  return allFiles.map((file) => {
    const contents = paired.get(file);
    return contents == null ? file : { ...file, contents };
  });
}

function deckPrefixFromFilePath(htmlFileName: string): string {
  const normalized = htmlFileName.replaceAll('\\', '/');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) return '';
  const dirParts = normalized.substring(0, lastSlash).split('/');
  return dirParts
    .map((p) => p.replace(/ [a-f0-9]{32}$/i, '').trim())
    .filter(Boolean)
    .join('::');
}

function composeCrossFileInstructions(
  priorFronts: string[],
  userInstructions: string | undefined,
  cardSize: string | undefined
): string | undefined {
  if (priorFronts.length === 0) return userInstructions;
  const topUp = buildTopUpInstruction(priorFronts, cardSize);
  return userInstructions ? `${userInstructions}\n\n${topUp}` : topUp;
}

interface ClaudeConversionResult {
  deckInfoArrays: DeckInfo[][];
  crossFileDedup: CrossFileDedupState | undefined;
  ownsDedup: boolean;
  // Cards this call's own files lost to the dedup backstop. Concurrent files
  // share one state, so a delta on `state.suppressed` would also count a
  // sibling's drops.
  ownSuppressed: number;
  // The credit guard tripped mid-run; the caller ships the cards produced so
  // far and attaches the credits warning.
  tripped: boolean;
  // Files of several that Claude made no cards from, in upload order, and
  // the first one's error for when nothing else ships.
  failedFileWarnings: string[];
  firstSkippedError: unknown;
}

// The per-call guard can trip mid-run when a concurrent conversion drains the
// balance. When it does, stop issuing Claude calls and ship the cards produced
// so far — the deck carries a credits warning and the job never fails. There is
// no standard-parser recovery of the untouched files: a partial AI deck with a
// warning beats mixing two engines' output in one deck.
function salvagedDecksOf(error: AiCreditsExhaustedError): DeckInfo[] {
  return error instanceof AiCreditsTrippedWithSalvage
    ? error.salvagedDecks
    : [];
}

// In an upload of several files, one Claude could not make cards from is
// left out and named in a warning, like a failed chunk inside one file. An
// outage or a credit stop is not about one file and still stops the run, and
// when every file failed the first file's reason is the upload's answer.
function skippedFileFailures(fileCount: number) {
  const errors = new Map<number, unknown>();
  const warningsByIndex = new Map<number, string>();
  const firstError = () =>
    [...errors.entries()].sort(([a], [b]) => a - b)[0]?.[1];
  return {
    get warnings(): string[] {
      return [...warningsByIndex.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, warning]) => warning);
    },
    firstError,
    skip(index: number, fileName: string, error: unknown): boolean {
      const reason = fileCount >= 2 ? aiFileFailureReason(error) : null;
      if (reason == null) return false;
      errors.set(index, error);
      warningsByIndex.set(index, aiFileFailedWarning(fileName, reason));
      return true;
    },
    throwIfEveryFileFailed(): void {
      if (errors.size > 0 && errors.size === fileCount) throw firstError();
    },
  };
}

// Files convert at AI_FILE_CONCURRENCY at a time. A file that starts after
// others finished still gets their fronts in its prompt; the exact-match
// backstop in absorbFileIntoCrossFileDedup runs as each file lands, so no
// duplicate survives whichever order the files finish in.
async function runCrossFileDedupConversion(
  htmlFiles: DeckParserInput['files'],
  generateForFile: (
    file: DeckParserInput['files'][number],
    instructions?: string
  ) => Promise<DeckInfo[]>,
  userInstructions: string | undefined,
  cardSize: string | undefined,
  crossFileDedup: CrossFileDedupState
): Promise<{
  deckInfoArrays: DeckInfo[][];
  tripped: boolean;
  ownSuppressed: number;
  failedFileWarnings: string[];
  firstSkippedError: unknown;
}> {
  let tripped = false;
  let failed = false;
  let ownSuppressed = 0;
  const skipped = skippedFileFailures(htmlFiles.length);
  const absorb = (decks: DeckInfo[]): DeckInfo[] => {
    const before = crossFileDedup.suppressed;
    const kept = absorbFileIntoCrossFileDedup(crossFileDedup, decks);
    ownSuppressed += crossFileDedup.suppressed - before;
    return kept;
  };
  const deckInfoArrays = await mapWithConcurrency(
    htmlFiles,
    AI_FILE_CONCURRENCY,
    async (file, index) => {
      if (tripped || failed) return [] as DeckInfo[];
      const instructions = composeCrossFileInstructions(
        crossFileDedup.fronts,
        userInstructions,
        cardSize
      );
      try {
        return absorb(await generateForFile(file, instructions));
      } catch (error) {
        if (error instanceof AiCreditsExhaustedError) {
          tripped = true;
          return absorb(salvagedDecksOf(error));
        }
        if (skipped.skip(index, file.name, error)) return [] as DeckInfo[];
        failed = true;
        throw error;
      }
    }
  );
  skipped.throwIfEveryFileFailed();
  return {
    deckInfoArrays,
    tripped,
    ownSuppressed,
    failedFileWarnings: skipped.warnings,
    firstSkippedError: skipped.firstError(),
  };
}

async function runConcurrentClaudeConversion(
  htmlFiles: DeckParserInput['files'],
  generateForFile: (
    file: DeckParserInput['files'][number],
    instructions?: string
  ) => Promise<DeckInfo[]>,
  userInstructions: string | undefined
): Promise<{ deckInfoArrays: DeckInfo[][]; tripped: boolean }> {
  let tripped = false;
  const perFile = await mapWithConcurrency(
    htmlFiles,
    HTML_GENERATION_CONCURRENCY,
    async (file) => {
      if (tripped) {
        return [] as DeckInfo[];
      }
      try {
        return await generateForFile(file, userInstructions);
      } catch (error) {
        if (error instanceof AiCreditsExhaustedError) {
          tripped = true;
          return salvagedDecksOf(error);
        }
        throw error;
      }
    }
  );
  return { deckInfoArrays: perFile, tripped };
}

async function runClaudeConversion(
  htmlFiles: DeckParserInput['files'],
  generateForFile: (
    file: DeckParserInput['files'][number],
    instructions?: string
  ) => Promise<DeckInfo[]>,
  userInstructions: string | undefined,
  cardSize: string | undefined,
  threadedDedup: CrossFileDedupState | undefined
): Promise<ClaudeConversionResult> {
  const ownsDedup = threadedDedup == null && htmlFiles.length >= 2;
  const crossFileDedup =
    threadedDedup ?? (ownsDedup ? createCrossFileDedupState() : undefined);

  const {
    deckInfoArrays,
    tripped,
    ownSuppressed,
    failedFileWarnings,
    firstSkippedError,
  } = crossFileDedup
    ? await runCrossFileDedupConversion(
        htmlFiles,
        generateForFile,
        userInstructions,
        cardSize,
        crossFileDedup
      )
    : {
        ...(await runConcurrentClaudeConversion(
          htmlFiles,
          generateForFile,
          userInstructions
        )),
        ownSuppressed: 0,
        failedFileWarnings: [],
        firstSkippedError: undefined,
      };

  return {
    deckInfoArrays,
    crossFileDedup,
    ownsDedup,
    ownSuppressed,
    tripped,
    failedFileWarnings,
    firstSkippedError,
  };
}

function emitCrossFileConversionEvent(
  userId: number | null,
  state: CrossFileDedupState
): void {
  track('ai_conversion_completed', {
    userId,
    props: {
      source_file_count: state.filesProcessed,
      cross_file_duplicates_suppressed: state.suppressed,
    },
  });
}

// The standard-parser build, shared by the non-AI branch and the AI branch's
// zero-card fallback. Any aiWarning (an at-zero pre-check or a mid-run trip)
// rides along so the user still learns the deck was built without AI.
async function buildParserResult(
  input: DeckParserInput,
  allFiles: DeckParserInput['files'],
  convertedFiles: ConvertedFile[],
  aiWarning: string | undefined
): Promise<PrepareDeckResult> {
  const autoParser = newDeckParser(
    input,
    withParserContents(allFiles, convertedFiles)
  );
  const coloredTextPageCount = sumColoredTextPages(convertedFiles);

  if (autoParser.totalCardCount() === 0) {
    if (convertedFiles.length > 0) {
      parseConvertedHtml(autoParser, input, convertedFiles);
    } else {
      const parser = autoParser;
      const apkg = await parser.tryExperimental();
      return {
        name: getDeckFilename(parser.name ?? input.name),
        apkg,
        apkgPath: parser.customExporter.savedApkgPath ?? undefined,
        deck: parser.payload,
        cardCount: parser.totalCardCount(),
        mcqCount: 0,
        mcqSkippedCount: 0,
        warning: aiWarning ?? parserWarning(parser),
        droppedImageCount: parser.droppedImageCount,
        coloredTextPageCount,
        expiredNotionImageCount: parser.expiredNotionImageCount,
        missingLocalImageCount: parser.missingLocalImageCount,
        plainTextFallbackImageCount: parser.plainTextFallbackImageCount,
        emptyBackCount: parser.emptyBackCount,
        blankBackCount: parser.blankBackCount,
        // This is the branch a document takes when nothing recognised it, so it
        // is exactly the population a rescue has to clear. Without a score here
        // the corpus is made only of successes, and a floor calibrated on
        // successes cannot judge a failure.
        engine: 'parser',
        score: scoreCandidateDeck(
          parser.payload.flatMap((deck) => deck.cards),
          allFiles.reduce(
            (sum, f) => sum + (f.size ?? f.contents?.length ?? 0),
            0
          )
        ),
        inducedRule: shippedInducedRule(
          parser.inducedRule,
          parser.totalCardCount()
        ),
        guidEntries: parser.issuedGuidEntries,
        uploadIdentityStats: uploadIdentityStatsFor(input, parser),
        cardsHeldBack: parser.cardsHeldBack,
        cardsLeftOut: parser.cardsLeftOut,
        pdfPageCount: sumPdfPageCount(convertedFiles),
        pdfFallbackMode: pdfFallbackModeOf(convertedFiles),
      };
    }
  }

  const word = wordLayoutContext(input, allFiles, convertedFiles);
  let parser =
    word?.pickedHtml == null
      ? autoParser
      : word.parse(word.pickedHtml, input.workspace);
  let wordLayout = word?.applied;
  let built = await buildCounted(parser, input.workspace);
  if (word?.asks === true && parser.blankBackCount > 0) {
    const answered = await answerWordLayout(word, parser, input.workspace);
    parser = answered.parser;
    built = answered.built;
    wordLayout = answered.applied;
  }
  const {
    apkg,
    mcqCount,
    mcqSkippedCount,
    cherrySkippedCount,
    foldedToggleCount,
  } = built;
  return {
    name: getDeckFilename(parser.name),
    apkg,
    apkgPath: parser.customExporter.savedApkgPath ?? undefined,
    deck: parser.payload,
    cardCount: parser.totalCardCount(),
    mcqCount,
    mcqSkippedCount,
    cherrySkippedCount,
    foldedToggleCount,
    notionEmptyBackCount: parser.notionEmptyBackCount,
    blankBackCount: parser.blankBackCount,
    warning: aiWarning ?? parserWarning(parser),
    droppedImageCount: parser.droppedImageCount,
    coloredTextPageCount,
    expiredNotionImageCount: parser.expiredNotionImageCount,
    missingLocalImageCount: parser.missingLocalImageCount,
    plainTextFallbackImageCount: parser.plainTextFallbackImageCount,
    emptyBackCount: parser.emptyBackCount,
    parsePath: parser.parsePathSignature(),
    engine: 'parser',
    score: scoreCandidateDeck(
      parser.payload.flatMap((deck) => deck.cards),
      allFiles.reduce((sum, f) => sum + (f.size ?? f.contents?.length ?? 0), 0)
    ),
    inducedRule: shippedInducedRule(
      parser.inducedRule,
      parser.totalCardCount()
    ),
    guidEntries: parser.issuedGuidEntries,
    uploadIdentityStats: uploadIdentityStatsFor(input, parser),
    cardsHeldBack: parser.cardsHeldBack,
    cardsLeftOut: parser.cardsLeftOut,
    pdfPageCount: sumPdfPageCount(convertedFiles),
    pdfFallbackMode: pdfFallbackModeOf(convertedFiles),
    emptyReason:
      parser.totalCardCount() === 0 ? parser.emptyDeckReason() : undefined,
    rescueCandidates:
      parser.totalCardCount() === 0 ? parser.rescueCandidates : undefined,
    ...(wordLayout == null ? {} : { wordLayout }),
  };
}

interface CountedBuild {
  apkg: Buffer;
  mcqCount: number;
  mcqSkippedCount: number;
  cherrySkippedCount: number;
  foldedToggleCount: number;
}

async function buildCounted(
  parser: DeckParser,
  workspace: Workspace
): Promise<CountedBuild> {
  const sum = (count: (deck: Deck) => number) =>
    parser.payload.reduce((total, deck) => total + count(deck), 0);
  const mcqCount = sum((deck) => deck.mcqCount);
  const mcqSkippedCount = sum((deck) => deck.mcqSkippedCount);
  const cherrySkippedCount = sum((deck) => deck.cherrySkippedCount);
  const foldedToggleCount = sum((deck) => deck.foldedToggleCount);
  const apkg = await parser.build(workspace);
  return {
    apkg,
    mcqCount,
    mcqSkippedCount,
    cherrySkippedCount,
    foldedToggleCount,
  };
}

interface WordLayoutContext {
  wordHtml: string;
  pickedHtml: string | null;
  applied?: AppliedWordLayout;
  asks: boolean;
  savedLayout: WordLayoutRule | null;
  parse: (html: string, workspace: Workspace) => DeckParser;
}

function wordLayoutContext(
  input: DeckParserInput,
  allFiles: DeckParserInput['files'],
  convertedFiles: ConvertedFile[]
): WordLayoutContext | null {
  const wordFile = convertedFiles.find((file) => file.wordHtml != null);
  const wordHtml = wordFile?.wordHtml;
  if (wordFile == null || wordHtml == null) return null;
  const { settings } = input;
  const picked = settings.pickedWordLayout;
  const parse = (html: string, workspace: Workspace): DeckParser => {
    const forced = newDeckParser(
      { ...input, workspace },
      allFiles.map((file) =>
        file === wordFile ? { ...file, contents: Buffer.from(html) } : file
      )
    );
    if (forced.totalCardCount() === 0) {
      parseConvertedHtml(forced, input, convertedFiles);
    }
    return forced;
  };
  let applied: AppliedWordLayout | undefined;
  if (picked != null) {
    applied = { layout: picked, source: 'picked' };
  } else if (settings.keptWordLayoutAsIs) {
    applied = { layout: 'as-is', source: 'picked' };
  }
  return {
    wordHtml,
    pickedHtml: picked == null ? null : forcedWordHtml(wordHtml, picked),
    applied,
    asks: applied == null && settings.askWordLayout,
    savedLayout: settings.savedWordLayout ?? null,
    parse,
  };
}

async function measureWordLayout(
  word: WordLayoutContext,
  html: string,
  workspace: Workspace
): Promise<DeckParser | null> {
  const scratch = new Workspace(true, 'fs');
  try {
    const parser = word.parse(html, scratch);
    if (parser.totalCardCount() === 0) return null;
    await parser.processCardsWithoutPackaging(workspace);
    return parser;
  } finally {
    await fs.promises.rm(scratch.location, { recursive: true, force: true });
  }
}

async function answerWordLayout(
  word: WordLayoutContext,
  delivered: DeckParser,
  workspace: Workspace
): Promise<{
  parser: DeckParser;
  built: CountedBuild;
  applied: AppliedWordLayout;
}> {
  const saved = word.savedLayout;
  const measure = (html: string) => measureWordLayout(word, html, workspace);
  const savedFits =
    saved != null && !(await yieldsToLabels(word.wordHtml, saved, measure));
  const savedHtml = savedFits ? forcedWordHtml(word.wordHtml, saved) : null;
  if (saved != null && savedHtml != null) {
    const builtPath = delivered.customExporter.savedApkgPath;
    if (builtPath != null) await fs.promises.rm(builtPath, { force: true });
    const parser = word.parse(savedHtml, workspace);
    const built = await buildCounted(parser, workspace);
    if (fillsTheBacks(parser)) {
      return { parser, built, applied: { layout: saved, source: 'saved' } };
    }
  }
  throw new WordLayoutChoiceError(
    await wordLayoutDryRun({
      wordHtml: word.wordHtml,
      delivered,
      savedLayout: saved,
      measure,
    })
  );
}

function parseConvertedHtml(
  parser: DeckParser,
  input: DeckParserInput,
  convertedFiles: ConvertedFile[]
): void {
  const htmlFile = convertedFiles.find((file) => isHTMLFile(file.name));
  parser.processFirstFile(htmlFile?.name ?? input.name);
}

function isClaudeTextInput(name: string): boolean {
  return Boolean(isHTMLFile(name) || isMarkdownFile(name) || isPlainText(name));
}

// Each segment of an upload path is capped on disk so a name over 255 bytes
// can be written; cards keep the full name and are pointed at the disk path.
function workspacePathFor(name: string): string {
  return name.split('/').map(capFileNameBytes).join('/');
}

function withWorkspaceMediaPaths(
  decks: DeckInfo[],
  workspacePaths: ReadonlyMap<string, string>
): DeckInfo[] {
  if (workspacePaths.size === 0) return decks;
  return decks.map((deck) => ({
    ...deck,
    cards: deck.cards.map((card) => ({
      ...card,
      media: card.media.map((entry) => ({
        ...entry,
        path: workspacePaths.get(entry.path) ?? entry.path,
      })),
    })),
  }));
}

async function buildClaudeDeck(
  input: DeckParserInput,
  allFiles: DeckParserInput['files'],
  convertedFiles: ConvertedFile[],
  pdfImageFallbackNames: Set<string>,
  tTotal: number
): Promise<PrepareDeckResult | undefined> {
  console.log('[PrepareDeck] Claude branch: collecting HTML content');
  const htmlFiles = allFiles.filter(
    (f) => isClaudeTextInput(f.name) && f.contents
  );
  // Figure images extracted per source file (PDF text-layer, DOCX) travel
  // to their own HTML via pdfFigureNamesByHtml below; keeping them out of
  // the shared pool stops the unclaimed-media fallback from offering one
  // file's figures to every other file's prompt.
  const perFileFigureNames = new Set(
    convertedFiles.flatMap(
      (f) => f.extraFiles?.map((image) => image.name) ?? []
    )
  );
  const mediaFiles = allFiles
    .filter(
      (f) => !isClaudeTextInput(f.name) && !perFileFigureNames.has(f.name)
    )
    .map((f) => f.name);

  const pdfFigureNamesByHtml = new Map(
    convertedFiles
      .filter((f) => (f.extraFiles?.length ?? 0) > 0)
      .map((f) => [f.name, f.extraFiles!.map((image) => image.name)])
  );

  const workspacePaths = new Map(
    allFiles
      .map((file) => [file.name, workspacePathFor(file.name)] as const)
      .filter(([name, diskPath]) => name !== diskPath)
  );
  const tWrite = Date.now();
  await Promise.all(
    allFiles
      .map((file) => ({
        name: workspacePaths.get(file.name) ?? file.name,
        contents: file.contents,
      }))
      .filter((file) => file.contents)
      .map((file) => writeWorkspaceFile(input.workspace.location, file))
  );
  console.log('[PrepareDeck] Claude branch: files written', {
    durationMs: Date.now() - tWrite,
  });

  writePdfImageFallbackMarker(input.workspace.location, [
    ...pdfImageFallbackNames,
  ]);

  const userInstructions = input.settings.userInstructions;
  const cardStyle = input.settings.cardStyle || undefined;
  const fieldMapping = input.settings.fieldMapping;
  console.log('[PrepareDeck] Claude branch: calling generateDeckInfo', {
    htmlFileCount: htmlFiles.length,
    mediaFilesCount: mediaFiles.length,
    hasUserInstructions: !!userInstructions?.trim(),
    cardStyle,
    hasFieldMapping: fieldMapping != null,
  });
  const tClaude = Date.now();
  const providerStop: {
    refusal?: AiProviderStoppedError;
    chunksRefused: boolean;
  } = { chunksRefused: false };
  const baseGenerateDeckInfoOptions = {
    isPaying: input.noLimits,
    userId: input.userId ?? null,
    agreedAiProvider: input.settings.agreedAiProvider,
    anonymousPassId: input.anonymousPassId ?? null,
    aiGift: input.aiGift ?? null,
    boughtCredits: input.boughtCredits === true,
    requestId: input.requestId,
    comprehensive: input.settings.aiComprehensive,
    conversionResultCache: getConversionResultCache(),
    tagWorkBudget: new TagWorkBudget(),
    onStoppedByProvider: () => {
      providerStop.chunksRefused = true;
    },
  };
  const optionsForFile = (f: (typeof htmlFiles)[number]) =>
    pdfImageFallbackNames.has(f.name)
      ? {
          ...baseGenerateDeckInfoOptions,
          pdfImageFallback: {
            mediaBaseDir: input.workspace.location,
            attachPageImages: input.settings.embedImages,
          },
        }
      : { ...baseGenerateDeckInfoOptions, sourceFileName: f.name };
  const generateFileDeckInfo = (
    f: (typeof htmlFiles)[number],
    instructions?: string
  ) =>
    generateDeckInfo(
      f.contents!.toString(),
      [
        ...mediaFilesForHtmlFile(
          f.name,
          mediaFiles,
          htmlFiles.map((h) => h.name)
        ),
        ...(pdfFigureNamesByHtml.get(f.name) ?? []),
      ],
      instructions,
      input.onProgress,
      cardStyle,
      input.settings.cardSize,
      fieldMapping,
      optionsForFile(f)
    ).then((decks) => withDeckStyle(decks, input.settings));
  const generateForFile = async (
    f: (typeof htmlFiles)[number],
    instructions?: string
  ): Promise<DeckInfo[]> => {
    if (providerStop.refusal != null) return [];
    try {
      return await generateFileDeckInfo(f, instructions);
    } catch (error) {
      if (!(error instanceof AiProviderStoppedError)) throw error;
      providerStop.refusal = error;
      return [];
    }
  };

  const {
    deckInfoArrays,
    crossFileDedup,
    ownsDedup,
    ownSuppressed,
    tripped,
    failedFileWarnings,
    firstSkippedError,
  } = await runClaudeConversion(
    htmlFiles,
    generateForFile,
    userInstructions,
    input.settings.cardSize,
    input.crossFileDedup
  );

  if (ownsDedup && crossFileDedup) {
    emitCrossFileConversionEvent(input.userId ?? null, crossFileDedup);
  }

  const aiDecks = deckInfoArrays.flatMap((decks, i) => {
    const prefix = deckPrefixFromFilePath(htmlFiles[i].name);
    return withWorkspaceMediaPaths(decks, workspacePaths)
      .filter((d) => d.cards.length > 0)
      .map((d) => ({
        ...d,
        name: prefix ? `${prefix}::${d.name}` : d.name,
      }));
  });

  // The credit guard tripped mid-run: ship the cards produced so far and flag
  // the credits warning. No standard-parser recovery of the untouched files —
  // a partial AI deck with a warning beats mixing engines in one deck.
  const creditsWarning = tripped
    ? AI_CREDITS_EXHAUSTED_WARNING_CODE
    : undefined;
  if (tripped) {
    console.info(
      '[PrepareDeck] Claude branch: credit guard tripped, shipping produced cards'
    );
  }

  // Applied to the merged decks, so cards salvaged after a credit trip get the
  // user's note types too.
  const deckInfo = withUserNoteTypes(
    aiDecks,
    input.settings
  ) as unknown as Deck[];
  // Counted per file against the media that file was actually offered, so an
  // image handed to one file but skipped there is not masked by another file
  // using a different image.
  const htmlFileNames = htmlFiles.map((h) => h.name);
  const offeredImagesNotUsed = deckInfoArrays.reduce(
    (sum, decks, i) =>
      sum +
      countOfferedImagesNotUsed(decks, [
        ...mediaFilesForHtmlFile(htmlFiles[i].name, mediaFiles, htmlFileNames),
        ...(pdfFigureNamesByHtml.get(htmlFiles[i].name) ?? []),
      ]),
    0
  );
  console.log('[PrepareDeck] Claude branch: generateDeckInfo done', {
    durationMs: Date.now() - tClaude,
    htmlFilesProcessed: htmlFiles.length,
    totalDecks: deckInfo.length,
    totalCards: deckInfo.reduce((sum, d) => sum + d.cards.length, 0),
    offeredImagesNotUsed,
  });

  // An empty AI deck must never reach the Python exporter — a zero-card deck
  // throws PythonZeroCardsError and fails the whole upload.
  if (deckInfo.length === 0) {
    // A skipped file and nothing from the rest: the skipped file's reason
    // answers the upload, as it would have before files could be skipped.
    if (firstSkippedError != null && !tripped) throw firstSkippedError;
    if (providerStop.refusal != null && !tripped) throw providerStop.refusal;
    // In a multi-file upload a later file whose cards were all covered by
    // earlier files has nothing of its own to export; drop it and let the
    // earlier files carry the upload.
    if (crossFileDedup && ownSuppressed > 0 && !tripped) {
      console.info(
        '[PrepareDeck] Claude branch: file fully covered by earlier files',
        {
          suppressed: crossFileDedup.suppressed,
          filesProcessed: crossFileDedup.filesProcessed,
        }
      );
      return undefined;
    }
    // A single-file upload whose only chunk tripped mid-run (or an AI pass that
    // produced nothing) falls back to the standard parser and carries the
    // credits warning, so the upload degrades gracefully instead of crashing.
    console.info('[PrepareDeck] Claude branch: no AI cards, parser fallback', {
      tripped,
    });
    // Nothing of this file came from Claude, so a wait-ceiling stop is not
    // told as "part of the file"; clear it so a later file is not told either.
    if (tripped) takeCreditPaidStop(input.userId ?? null);
    return buildParserResult(input, allFiles, convertedFiles, creditsWarning);
  }

  const deckName =
    deckInfo.length === 1
      ? deckInfo[0].name
      : (input.name ?? deckInfo[0]?.name ?? 'Untitled Deck');
  const packageName =
    deckInfo.length === 1 ? deckName : withoutConvertedExtension(deckName);
  const exporter = new CustomExporter(deckName, input.workspace.location);
  exporter.configure(deckInfo, { isFree: !input.noLimits });
  const tExport = Date.now();
  const apkg = await exporter.save();
  const claudeCardCount = deckInfo.reduce((sum, d) => sum + d.cards.length, 0);
  console.log('[PrepareDeck] Claude branch: exporter.save done', {
    durationMs: Date.now() - tExport,
  });
  console.log('[PrepareDeck] done (Claude path)', {
    totalMs: Date.now() - tTotal,
  });
  // Credits with no plan ran out part-way through this file: the deck holds
  // the part Claude made, so the notice says so instead of "built without AI",
  // and My decks names the file.
  const partOfFile = tripped && paidWithCredits(input);
  const stop = partOfFile ? takeCreditPaidStop(input.userId ?? null) : null;
  const stoppedByProvider =
    providerStop.refusal != null || providerStop.chunksRefused;
  if (stoppedByProvider) {
    console.info(
      '[PrepareDeck] Claude branch: chosen AI provider stopped partway, shipping produced cards',
      { refusedWholeFile: providerStop.refusal != null }
    );
  }
  return {
    name: getDeckFilename(packageName),
    apkg,
    apkgPath: exporter.savedApkgPath ?? undefined,
    deck: [],
    cardCount: claudeCardCount,
    warning:
      partialCreditsWarning(partOfFile, stop) ??
      creditsWarning ??
      providerStoppedWarning(stoppedByProvider),
    failedFileWarnings: withPartialFileWarning(
      failedFileWarnings,
      input.name ?? deckName,
      partialFileReasonOf(partOfFile, stop, stoppedByProvider)
    ),
    // The Claude branch returns deck: [], so a caller that scores from `deck`
    // measures nothing on every AI conversion. Scored here, where the cards
    // still exist.
    engine: 'claude',
    score: scoreCandidateDeck(
      deckInfo.flatMap((d) => d.cards),
      htmlFiles.reduce((sum, f) => sum + (f.size ?? f.contents?.length ?? 0), 0)
    ),
    mcqCount: 0,
    mcqSkippedCount: 0,
    droppedImageCount: convertedFiles.reduce(
      (sum, f) => sum + (f.droppedImageCount ?? 0),
      0
    ),
    coloredTextPageCount: sumColoredTextPages(convertedFiles),
    expiredNotionImageCount: 0,
    missingLocalImageCount: 0,
    plainTextFallbackImageCount: 0,
    emptyBackCount: 0,
    pdfPageCount: sumPdfPageCount(convertedFiles),
  };
}

function partialCreditsWarning(
  partOfFile: boolean,
  stop: CreditPaidStop | null
): string | undefined {
  if (!partOfFile) return undefined;
  if (stop === 'took_too_long') return AI_CREDITS_PARTIAL_SLOW_WARNING_CODE;
  if (stop === 'stopped') return AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE;
  return AI_CREDITS_PARTIAL_WARNING_CODE;
}

type PartialFileReason = 'took_too_long' | 'stopped_early' | 'credits_ran_out';

function partialFileReason(stop: CreditPaidStop | null): PartialFileReason {
  if (stop === 'took_too_long') return 'took_too_long';
  if (stop === 'stopped') return 'stopped_early';
  return 'credits_ran_out';
}

// The chosen provider refusing partway (out of its own credit, or switched
// off) is told like a credit-paid stop: the deck covers only part of the file.
function providerStoppedWarning(
  stoppedByProvider: boolean
): string | undefined {
  return stoppedByProvider
    ? AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE
    : undefined;
}

function partialFileReasonOf(
  partOfFile: boolean,
  stop: CreditPaidStop | null,
  stoppedByProvider: boolean
): PartialFileReason | null {
  if (partOfFile) return partialFileReason(stop);
  if (stoppedByProvider) return 'stopped_early';
  return null;
}

function withPartialFileWarning(
  failedFileWarnings: string[],
  fileName: string,
  reason: PartialFileReason | null
): string[] {
  if (reason == null) return failedFileWarnings;
  return [...failedFileWarnings, aiFileFailedWarning(fileName, reason)];
}

// Whether this upload's actual files will reach Claude, not merely whether an
// AI toggle is persisted on the account. claudeAIFlashcards routes every file
// through the AI branch; the image-quiz toggle only reaches Claude when an
// image is present. Gating the pre-check on this keeps a plain markdown/HTML
// upload from getting a false "built without AI" credits notice when the image
// toggle happens to be left on. An all-PDF page-pairs upload skips Claude, so it
// does not invoke AI at all.
export function conversionInvokesAi(
  settings: DeckParserInput['settings'],
  files: DeckParserInput['files']
): boolean {
  if (settings.claudeAIFlashcards && !pagePairsSuppressesAi(settings, files)) {
    return true;
  }
  if (
    settings.imageQuizHtmlToAnki &&
    files.some((file) => isImageFile(file.name))
  ) {
    return true;
  }
  return false;
}

interface ResolvedAiGate {
  exhausted: boolean;
  warning?: string;
}

// Claude cards run for a paying upload, or for an account with no plan whose
// upload reached Claude on credits (the free gift or bought credits). Credits
// open nothing else: card limits, page caps, image quizzes and comprehensive
// mode still read noLimits alone.
function claudeCardsAllowed(input: DeckParserInput): boolean {
  return input.noLimits || paidWithCredits(input);
}

// The start-of-conversion pre-check is one question: is the balance already at
// zero for a conversion that will actually invoke Claude. If so the deck builds
// with the standard parser and carries the credits warning; otherwise the
// conversion proceeds and the always-on per-call guard catches any mid-run dip.
// No cost estimate — the guard is the safety net.
async function resolveAiConversionGate(
  input: DeckParserInput,
  files: DeckParserInput['files']
): Promise<ResolvedAiGate> {
  const willInvokeAi =
    claudeCardsAllowed(input) && conversionInvokesAi(input.settings, files);
  if (willInvokeAi) {
    await assertAiProviderChoiceBuilt(
      uploadAiSubjectOf(input.userId ?? null, input.settings.agreedAiProvider)
    );
    const status = await getAiBudgetStatus({
      userId: input.userId ?? null,
      anonymousPassId: input.anonymousPassId ?? null,
      ...(input.aiGift == null ? {} : { aiGift: input.aiGift }),
      ...(input.boughtCredits === true ? { boughtCredits: true } : {}),
    });
    if (status.exhausted) {
      return { exhausted: true, warning: AI_CREDITS_EXHAUSTED_WARNING_CODE };
    }
  }
  return { exhausted: false };
}

export async function PrepareDeck(
  input: DeckParserInput
): Promise<PrepareDeckResult | undefined> {
  const tTotal = Date.now();

  const files = dedupeFilesByName(input.files);

  const fileSummary = summarizeFileNames(files.map((f) => f.name));
  console.info('[PrepareDeck] received', fileSummary);

  console.log('[PrepareDeck] start', {
    name: logFileLabel(input.name),
    fileCount: files.length,
    claudeEnabled: input.settings.claudeAIFlashcards,
    noLimits: input.noLimits,
  });

  const aiGate = await resolveAiConversionGate(input, files);
  const aiCreditsExhausted = aiGate.exhausted;
  if (aiCreditsExhausted) {
    console.info('[PrepareDeck] AI credits exhausted, building without AI', {
      name: logFileLabel(input.name),
    });
  }
  const ai = await conversionStateFor(input, files, aiCreditsExhausted);

  const tConvert = Date.now();
  const results = await mapWithConcurrency(
    files,
    FILE_CONVERSION_CONCURRENCY,
    (file) => convertFile(file, input, ai)
  );
  const convertedFiles = results.flatMap((r) => (r ? [r] : []));
  console.log('[PrepareDeck] file conversions done', {
    convertedCount: convertedFiles.length,
    durationMs: Date.now() - tConvert,
  });

  // Images Claude declined, with nothing else to convert: say so, so an upload
  // of several files can leave this one out by name instead of failing.
  if (
    ai.declined != null &&
    !ai.tripped &&
    convertedFiles.length === 0 &&
    files.every((file) => isImageFile(file.name))
  ) {
    throw ai.declined;
  }

  const pdfImageFallbackNames = new Set(
    convertedFiles.filter((f) => f.imageFallback).map((f) => f.name)
  );

  const allFiles = assembleParserFiles(files, convertedFiles);

  if (
    ai.providerRefusal != null &&
    convertedFiles.length === 0 &&
    files.every((file) => isImageFile(file.name))
  ) {
    throw ai.providerRefusal;
  }

  if (
    input.settings.claudeAIFlashcards &&
    claudeCardsAllowed(input) &&
    !aiCreditsExhausted &&
    !pagePairsSuppressesAi(input.settings, files)
  ) {
    return withPhotoRefusalNotice(
      await buildClaudeDeckKeepingPhotoReads(
        input,
        allFiles,
        convertedFiles,
        pdfImageFallbackNames,
        tTotal,
        ai
      ),
      input,
      ai
    );
  }

  // At-zero pre-check or a mid-run vision-branch trip both fall back to the
  // parser carrying the credits warning.
  const aiWarning =
    aiGate.warning ??
    (ai.tripped ? AI_CREDITS_EXHAUSTED_WARNING_CODE : undefined);

  return withPhotoRefusalNotice(
    await buildParserResult(input, allFiles, convertedFiles, aiWarning),
    input,
    ai
  );
}

// A photo read is billed when it returns, so a deck the provider then refuses
// must not end in the "no credits were used" refusal: the photos already read
// become cards through the parser, with the partial notice.
async function buildClaudeDeckKeepingPhotoReads(
  input: DeckParserInput,
  allFiles: DeckParserInput['files'],
  convertedFiles: ConvertedFile[],
  pdfImageFallbackNames: Set<string>,
  tTotal: number,
  ai: AiConversionState
): Promise<PrepareDeckResult | undefined> {
  try {
    return await buildClaudeDeck(
      input,
      allFiles,
      convertedFiles,
      pdfImageFallbackNames,
      tTotal
    );
  } catch (error) {
    if (!(error instanceof AiProviderStoppedError) || ai.photosRead === 0) {
      throw error;
    }
    console.info(
      '[PrepareDeck] image quiz: chosen AI provider refused the deck after a billed photo read, shipping the read photos',
      { photosRead: ai.photosRead }
    );
    ai.providerRefusal = ai.providerRefusal ?? error;
    return buildParserResult(input, allFiles, convertedFiles, undefined);
  }
}

type PhotoRefusalNoticeTarget = Pick<
  PrepareDeckResult,
  'name' | 'cardCount' | 'warning' | 'failedFileWarnings'
>;

function withPhotoRefusalNotice<T extends PhotoRefusalNoticeTarget | undefined>(
  result: T,
  input: DeckParserInput,
  ai: AiConversionState
): T {
  if (ai.providerRefusal == null) return result;
  if (result == null || result.cardCount === 0) {
    if (ai.photosRead === 0) throw ai.providerRefusal;
    return result;
  }
  console.info(
    '[PrepareDeck] image quiz: chosen AI provider stopped partway, shipping produced cards',
    { cardCount: result.cardCount }
  );
  const creditsWarning =
    result.warning != null && includesAiCreditsWarning([result.warning])
      ? result.warning
      : undefined;
  return {
    ...result,
    warning: creditsWarning ?? AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE,
    failedFileWarnings: withPartialFileWarning(
      result.failedFileWarnings ?? [],
      input.name ?? result.name,
      'stopped_early'
    ),
  };
}

export interface DeckInfoOnlyResult {
  deckInfoPath: string;
  outputPath: string;
  name: string;
  inputFileName: string;
  deck: Deck[];
  cardCount: number;
  mcqCount: number;
  mcqSkippedCount: number;
  cherrySkippedCount?: number;
  foldedToggleCount?: number;
  notionEmptyBackCount?: number;
  blankBackCount?: number;
  warning?: string;
  failedFileWarnings?: string[];
  droppedImageCount: number;
  coloredTextPageCount: number;
  expiredNotionImageCount: number;
  missingLocalImageCount: number;
  plainTextFallbackImageCount: number;
  emptyBackCount: number;
  parsePath?: string;
  engine?: ConversionEngine;
  score?: DeckScore;
  inducedRule?: InducedRescue;
  guidEntries?: IssuedCardGuid[];
  uploadIdentityStats?: UploadIdentityStats;
  needsIndividualBuild: boolean;
  emptyReason?: EmptyDeckReason;
  rescueCandidates?: RescueCandidate[];
}

export async function prepareDeckInfoOnly(
  input: DeckParserInput,
  deckSubWorkspace: Workspace,
  outputWorkspace: Workspace
): Promise<DeckInfoOnlyResult> {
  const files = dedupeFilesByName(input.files);
  const aiGate = await resolveAiConversionGate(input, files);
  const ai = await conversionStateFor(input, files, aiGate.exhausted);
  const results = await mapWithConcurrency(
    files,
    FILE_CONVERSION_CONCURRENCY,
    (file) => convertFile(file, input, ai)
  );
  const convertedFiles = results.flatMap((r) => (r ? [r] : []));
  const allFiles = assembleParserFiles(files, convertedFiles);
  const aiWarning =
    aiGate.warning ??
    (ai.tripped ? AI_CREDITS_EXHAUSTED_WARNING_CODE : undefined);

  const parser = newDeckParser(
    input,
    withParserContents(allFiles, convertedFiles)
  );
  const coloredTextPageCount = sumColoredTextPages(convertedFiles);

  if (parser.totalCardCount() === 0) {
    if (convertedFiles.length > 0) {
      const htmlFile = convertedFiles.find((file) => isHTMLFile(file.name));
      parser.processFirstFile(htmlFile?.name ?? input.name);
    } else {
      return withPhotoRefusalNotice<DeckInfoOnlyResult>(
        {
          deckInfoPath: '',
          outputPath: '',
          name: getDeckFilename(parser.name ?? input.name),
          inputFileName: input.name,
          deck: parser.payload,
          cardCount: 0,
          mcqCount: 0,
          mcqSkippedCount: 0,
          warning: aiWarning ?? parserWarning(parser),
          droppedImageCount: parser.droppedImageCount,
          coloredTextPageCount,
          expiredNotionImageCount: parser.expiredNotionImageCount,
          missingLocalImageCount: parser.missingLocalImageCount,
          plainTextFallbackImageCount: parser.plainTextFallbackImageCount,
          emptyBackCount: parser.emptyBackCount,
          needsIndividualBuild: true,
          emptyReason: parser.emptyDeckReason(),
        },
        input,
        ai
      );
    }
  }

  const outputPath = path.join(
    outputWorkspace.location,
    `${getDeckFilename(parser.name)}`
  );
  const deckInfoPath = await parser.writeDeckInfo(deckSubWorkspace);

  const mcqCount = parser.payload.reduce((sum, d) => sum + d.mcqCount, 0);
  const mcqSkippedCount = parser.payload.reduce(
    (sum, d) => sum + d.mcqSkippedCount,
    0
  );
  const cherrySkippedCount = parser.payload.reduce(
    (sum, d) => sum + d.cherrySkippedCount,
    0
  );
  const foldedToggleCount = parser.payload.reduce(
    (sum, d) => sum + d.foldedToggleCount,
    0
  );

  return withPhotoRefusalNotice<DeckInfoOnlyResult>(
    {
      deckInfoPath,
      outputPath,
      name: getDeckFilename(parser.name),
      inputFileName: input.name,
      deck: parser.payload,
      cardCount: parser.totalCardCount(),
      mcqCount,
      mcqSkippedCount,
      cherrySkippedCount,
      foldedToggleCount,
      notionEmptyBackCount: parser.notionEmptyBackCount,
      blankBackCount: parser.blankBackCount,
      warning: aiWarning ?? parserWarning(parser),
      droppedImageCount: parser.droppedImageCount,
      coloredTextPageCount,
      expiredNotionImageCount: parser.expiredNotionImageCount,
      missingLocalImageCount: parser.missingLocalImageCount,
      plainTextFallbackImageCount: parser.plainTextFallbackImageCount,
      emptyBackCount: parser.emptyBackCount,
      parsePath: parser.parsePathSignature(),
      engine: 'parser',
      score: scoreCandidateDeck(
        parser.payload.flatMap((deck) => deck.cards),
        allFiles.reduce(
          (sum, f) => sum + (f.size ?? f.contents?.length ?? 0),
          0
        )
      ),
      inducedRule: shippedInducedRule(
        parser.inducedRule,
        parser.totalCardCount()
      ),
      guidEntries: parser.uploadIdentityEntries,
      uploadIdentityStats: uploadIdentityStatsFor(input, parser),
      needsIndividualBuild: false,
      emptyReason:
        parser.totalCardCount() === 0 ? parser.emptyDeckReason() : undefined,
      rescueCandidates:
        parser.totalCardCount() === 0 ? parser.rescueCandidates : undefined,
    },
    input,
    ai
  );
}
