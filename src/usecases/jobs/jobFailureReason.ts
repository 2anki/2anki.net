import { APIResponseError, APIErrorCode } from '@notionhq/client';
import {
  PythonExitError,
  pythonExitMessage,
} from '../../lib/anki/buildPythonExitError';
import {
  ClaudeLargeSectionError,
  EmptyContentError,
} from '../../lib/claude/ClaudeService';
import {
  CONVERSION_TRUNCATED_MESSAGE,
  FileConversionError,
} from '../../infrastracture/adapters/fileConversion/claudeFileConversion';
import { EmptyDeckError, EmptyDeckReason } from './EmptyDeckError';
import { inferColumnMapping } from '../../lib/notionDatabase/inferColumnMapping';
import { isPdfPasswordSentinel } from '../../lib/pdf/pdfPasswordSentinel';
import { isNotionDatabaseNotPageError } from '../../services/NotionService/helpers/isNotionDatabaseNotPageError';
import { isRateLimited } from '../../services/NotionService/helpers/isRateLimited';
import {
  isConversionChildCrashedError,
  isConversionOutOfMemoryError,
} from '../../lib/workerTermination';
import { isWordDocumentTooLongError } from '../../infrastracture/adapters/fileConversion/wordDocumentTooLong';
import {
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from '../../infrastracture/adapters/fileConversion/convertPDFToImages';
import { ZIP_TOO_LARGE_ERROR_NAMES } from '../../lib/zip/zipTooLargeErrors';
import { MINDMAP_FILE_UNREADABLE } from '../../lib/parser/parsers/MindmapFileUnreadableError';

export const NOTION_DATABASE_NOT_PAGE_REASON =
  'This Notion link points to a database. We read the database rows as cards — share the database with the 2anki integration in Notion, then convert again.';

export const NOTION_TOKEN_EXPIRED_REASON = 'notion_token_expired';

export const CONVERSION_PROCESS_CRASHED_REASON =
  'This conversion stopped unexpectedly. Convert again, and if the file is very large, split it into smaller parts first.';

// The downloads page localizes any reason that says "too large" as the
// too_large upload error, so this copy matches that one.
export const CONVERSION_OUT_OF_MEMORY_REASON =
  'This file is too large to convert in one go. Split it into smaller files and convert each one separately.';

// The downloads page localizes this by a marker inside it;
// htmlNestedTooDeeply.parity.test.ts keeps the two in step.
export const HTML_NESTED_TOO_DEEPLY_REASON =
  'This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, then upload the file again.';

export const EMPTY_DECK_REASON_PREFIX = 'No cards in this deck yet.';

export function isEmptyDeckFailureReason(reason: string | null): boolean {
  return reason != null && reason.startsWith(EMPTY_DECK_REASON_PREFIX);
}

export const EMPTY_DECK_FAILURE_REASON =
  "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.";

// Each reason keeps the "No cards in this deck yet." prefix so the empty-deck
// detectors (web isEmptyDeckReason, normalizeFailureReasons bucket) still fire.
// The continuation carries the reason; the web keys its localized copy off the
// markers below, so keep them in sync with web ConversionResult.
export const EMPTY_DECK_ALL_FILTERED_REASON =
  'No cards in this deck yet. Your card filter removed every card. Cherry pick keeps only toggles marked 🍒 and skip drops toggles marked 🥑. Turn the filter off in card settings, or mark the toggles you want, then convert again.';

export const EMPTY_DECK_NO_CONTENT_REASON =
  'No cards in this deck yet. This file had no text we could read. Check that you exported the page with its content, then convert again.';

export const EMPTY_DECK_NOTION_EMPTY_PAGE_REASON =
  "No cards in this deck yet. This Notion page looks empty, or 2anki can't see what's on it. Add 2anki to this page and its sub-pages in Notion's Connections menu, then convert again.";

export const EMPTY_DECK_EMPTY_ANSWERS_REASON =
  'No cards in this deck yet. Your toggles have no answer inside them. Add an answer inside each toggle in Notion, then convert again.';

export const EMPTY_DECK_ANSWERS_NOT_LOADED_REASON =
  "No cards in this deck yet. 2anki couldn't load the answers inside your toggles from Notion. Convert again in a minute.";

export const EMPTY_DECK_TRUNCATED_REASON =
  'No cards in this deck yet. The free plan reads the first 100 blocks of a page, and they held no cards. Move your toggles to the top of the page, or upgrade to convert the whole page.';

export const EMPTY_DECK_NOT_SHARED_REASON =
  "No cards in this deck yet. Part of this page lives on pages 2anki can't see, like the source of a synced block. Add 2anki to those pages in Notion's Connections menu, then convert again.";

const EMPTY_DECK_MESSAGES = new Map<EmptyDeckReason, string>([
  ['all_filtered', EMPTY_DECK_ALL_FILTERED_REASON],
  ['empty_answers', EMPTY_DECK_EMPTY_ANSWERS_REASON],
  ['no_content', EMPTY_DECK_NO_CONTENT_REASON],
  ['answers_not_loaded', EMPTY_DECK_ANSWERS_NOT_LOADED_REASON],
  ['truncated', EMPTY_DECK_TRUNCATED_REASON],
  ['not_shared', EMPTY_DECK_NOT_SHARED_REASON],
]);

export function emptyDeckReasonMessage(reason: EmptyDeckReason): string {
  return EMPTY_DECK_MESSAGES.get(reason) ?? EMPTY_DECK_FAILURE_REASON;
}

// A Notion page that returned no blocks has nothing to export, so the upload
// advice about the exported file does not apply; the likely fix is sharing.
export function notionEmptyDeckReasonMessage(reason: EmptyDeckReason): string {
  if (reason === 'no_content') {
    return EMPTY_DECK_NOTION_EMPTY_PAGE_REASON;
  }
  return emptyDeckReasonMessage(reason);
}

export const MARKDOWN_LIKELY_LOSSY_REASON =
  'Notion Markdown exports flatten toggles — re-export this page as HTML and the toggles become flashcards.';

export const DOCX_UNREADABLE_REASON =
  "We couldn't read this .docx. It may have been renamed from another format. Try re-exporting it from Word or Google Docs.";

export const CLAUDE_PARSE_FAILED_REASON =
  "The AI's answer couldn't be turned into cards this time. Convert again, or try a smaller part of the file.";

export const DECK_TOO_LARGE_REASON =
  'This deck is too large to build as one file. Split the source and convert each part separately.';

export const COLUMNS_AMBIGUOUS_PREFIX = 'COLUMNS_AMBIGUOUS:';

export function isColumnsAmbiguousError(
  error: unknown
): error is Error & { code: string; columns: string[] } {
  return (
    error instanceof Error &&
    (error as Error & { code?: string }).code ===
      'NOTION_DATABASE_COLUMNS_AMBIGUOUS' &&
    Array.isArray((error as Error & { columns?: unknown }).columns)
  );
}

function buildColumnsAmbiguousReason(columns: string[]): string {
  const inferred = inferColumnMapping(columns);
  const payload = {
    columns,
    suggested: {
      frontField: inferred.frontField,
      backField: inferred.backField,
    },
  };
  return `${COLUMNS_AMBIGUOUS_PREFIX}${JSON.stringify(payload)}`;
}

export function isNotionUnauthorizedError(error: unknown): boolean {
  return (
    error instanceof APIResponseError &&
    error.code === APIErrorCode.Unauthorized
  );
}

function genericFailureReason(jobId = 'unavailable'): string {
  return `Something went wrong on our end converting this file. Job ID ${jobId}. Check status at 2anki.net/status — if everything's green, email support@2anki.net with the job ID.`;
}

function hasCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error && (error as Error & { code?: string }).code === code
  );
}

// The upload worker serialises errors across a process boundary as
// { message, name }, and GeneratePackagesUseCase rebuilds a plain Error from
// that; only EmptyDeckError and PythonExitError come back as their own class.
// Every other instanceof below therefore fails on the async upload path, so the
// classes whose message is meant to reach the user are matched by the name that
// survived instead.
function hasName(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

const isDocxParseError = (error: unknown): error is Error =>
  error instanceof Error && error.message.startsWith('docx_parse_failed');

// EpubWalker throws EpubNoAnnotationsError; the Kindle clippings path throws a
// plain Error with the same sentence shape. Both messages are already the copy.
const isNoHighlightsError = (error: unknown): error is Error =>
  error instanceof Error &&
  (error.name === 'EpubNoAnnotationsError' ||
    /no highlighted passages/.test(error.message) ||
    error.message.startsWith('No highlights found'));

// Errors whose message is already the sentence the user should read.
const MESSAGE_IS_REASON_NAMES = [
  'ImageOnlyContentError',
  'EpubTooLargeError',
  'ZipRecoveryTooLargeError',
  ...ZIP_TOO_LARGE_ERROR_NAMES,
  'NotionDatabaseColumnsError',
  'ClaudeRefusalError',
  'NotAPowerPointFileError',
  'AiProviderUnavailableError',
  'AiProviderChangedError',
  MINDMAP_FILE_UNREADABLE,
] as const;

const carriesItsOwnReason = (error: unknown): error is Error =>
  MESSAGE_IS_REASON_NAMES.some((name) => hasName(error, name));

// The synchronous upload path turns this sentinel into the enter-a-password
// state; the async (job) path has no such state, so the job needs the same
// message pdfinfo's own password error gets, not the generic fallback.
export const isLockedPdfError = (error: unknown): error is Error =>
  error instanceof Error &&
  (error.message.startsWith('pdfinfo_password') ||
    isPdfPasswordSentinel(error.message));

// pdfinfo reports a damaged file as a pdfinfo_failed message; pdf.js throws an
// InvalidPDFException ("Invalid PDF structure") whose raw text otherwise
// reaches the user with code unknown.
export const isUnreadablePdfError = (error: unknown): error is Error =>
  error instanceof Error &&
  (/^pdfinfo_(failed|spawn_failed)/.test(error.message) ||
    error.name === 'InvalidPDFException');

export const isPageLimitError = (error: unknown): error is Error =>
  error instanceof Error && error.message === PDF_EXCEEDS_MAX_PAGE_LIMIT;

// An AI restart converts the pages the first run left on disk. The page limit
// is checked before any page is rendered, so that restart has nothing to
// convert; the reason already says to split the file or pick a plan.
export function jobCanRestart(type: string | null, reason: string | null) {
  if (type === 'upload') {
    return false;
  }
  if (type === 'claude') {
    return reason !== PDF_EXCEEDS_MAX_PAGE_LIMIT;
  }
  return true;
}

export const PDF_UNREADABLE_REASON =
  'We could not read this PDF. It may be corrupted, password-protected, or an unsupported variant. Try re-exporting the PDF or splitting it into smaller files.';

export type JobFailureReasonCode =
  | 'empty_deck'
  | 'markdown_likely_lossy'
  | 'python_crash'
  | 'columns_ambiguous'
  | 'notion_token_expired'
  | 'parser_crash'
  | 'worker_timeout'
  | 'notion_rate_limited'
  | 'notion_not_found'
  | 'notion_database_not_page'
  | 'notion_database_columns'
  | 'apkg_too_large'
  | 'zip_invalid'
  | 'zip_recovery_too_large'
  | 'already_anki_deck'
  | 'pdf_password'
  | 'pdf_unreadable'
  | 'pdf_page_limit'
  | 'docx_unreadable'
  | 'no_highlights'
  | 'epub_too_large'
  | 'not_a_powerpoint'
  | 'ai_provider_unavailable'
  | 'ai_provider_changed'
  | 'mindmap_unreadable'
  | 'image_only'
  | 'deck_too_large'
  | 'claude_parse_failed'
  | 'claude_large_section'
  | 'claude_refusal'
  | 'empty_content'
  | 'conversion_process_crashed'
  | 'conversion_out_of_memory'
  | 'word_document_too_long'
  | 'html_too_large_to_parse'
  | 'html_nested_too_deeply'
  | 'unknown';

export function jobFailureReasonCode(error: unknown): JobFailureReasonCode {
  if (isConversionOutOfMemoryError(error)) {
    return 'conversion_out_of_memory';
  }
  if (isWordDocumentTooLongError(error)) {
    return 'word_document_too_long';
  }
  if (isHtmlTooLargeToParseError(error)) {
    return 'html_too_large_to_parse';
  }
  if (isHtmlNestedTooDeeplyError(error)) {
    return 'html_nested_too_deeply';
  }
  if (isConversionChildCrashedError(error)) {
    return 'conversion_process_crashed';
  }
  if (error instanceof EmptyDeckError) {
    return error.sourceFormat === 'markdown'
      ? 'markdown_likely_lossy'
      : 'empty_deck';
  }
  if (
    error instanceof ClaudeLargeSectionError ||
    hasName(error, 'ClaudeLargeSectionError')
  ) {
    return 'claude_large_section';
  }
  if (hasName(error, 'ClaudeRefusalError')) {
    return 'claude_refusal';
  }
  if (
    error instanceof EmptyContentError ||
    hasName(error, 'EmptyContentError')
  ) {
    return 'empty_content';
  }
  if (
    hasName(error, 'PythonZeroCardsError') ||
    hasName(error, 'EmptyDeckError')
  ) {
    return 'empty_deck';
  }
  if (error instanceof PythonExitError || hasName(error, 'PythonExitError')) {
    return 'python_crash';
  }
  if (hasName(error, 'ClaudeParseError')) {
    return 'claude_parse_failed';
  }
  if (hasName(error, 'ImageOnlyContentError')) {
    return 'image_only';
  }
  if (hasName(error, 'DeckTooLargeError')) {
    return 'deck_too_large';
  }
  if (hasName(error, 'EpubTooLargeError')) {
    return 'epub_too_large';
  }
  if (hasName(error, 'NotAPowerPointFileError')) {
    return 'not_a_powerpoint';
  }
  if (hasName(error, 'AiProviderUnavailableError')) {
    return 'ai_provider_unavailable';
  }
  if (hasName(error, 'AiProviderChangedError')) {
    return 'ai_provider_changed';
  }
  if (hasName(error, MINDMAP_FILE_UNREADABLE)) {
    return 'mindmap_unreadable';
  }
  if (
    hasName(error, 'ZipRecoveryTooLargeError') ||
    ZIP_TOO_LARGE_ERROR_NAMES.some((name) => hasName(error, name))
  ) {
    return 'zip_recovery_too_large';
  }
  if (hasName(error, 'NotionDatabaseColumnsError')) {
    return 'notion_database_columns';
  }
  if (isNoHighlightsError(error)) {
    return 'no_highlights';
  }
  if (isDocxParseError(error)) {
    return 'docx_unreadable';
  }
  if (isColumnsAmbiguousError(error)) {
    return 'columns_ambiguous';
  }
  if (isNotionUnauthorizedError(error)) {
    return 'notion_token_expired';
  }
  if (hasCode(error, 'PARSER_CRASH')) {
    return 'parser_crash';
  }
  if (hasCode(error, 'WORKER_TIMEOUT')) {
    return 'worker_timeout';
  }
  if (isRateLimited(error)) {
    return 'notion_rate_limited';
  }
  if (
    error instanceof APIResponseError &&
    error.code === APIErrorCode.ObjectNotFound
  ) {
    return 'notion_not_found';
  }
  if (isNotionDatabaseNotPageError(error)) {
    return 'notion_database_not_page';
  }
  if (hasCode(error, 'APKG_TOO_LARGE')) {
    return 'apkg_too_large';
  }
  if (hasCode(error, 'ZIP_INVALID') || hasName(error, 'IncompleteZipError')) {
    return 'zip_invalid';
  }
  if (error instanceof Error && /already an Anki deck/.test(error.message)) {
    return 'already_anki_deck';
  }
  if (isLockedPdfError(error)) {
    return 'pdf_password';
  }
  if (isUnreadablePdfError(error)) {
    return 'pdf_unreadable';
  }
  if (isPageLimitError(error)) {
    return 'pdf_page_limit';
  }
  return 'unknown';
}

export function jobFailureReasonFromError(
  error: unknown,
  jobId?: string
): string {
  if (
    isConversionOutOfMemoryError(error) ||
    isWordDocumentTooLongError(error) ||
    isHtmlTooLargeToParseError(error)
  ) {
    return CONVERSION_OUT_OF_MEMORY_REASON;
  }
  if (isHtmlNestedTooDeeplyError(error)) {
    return HTML_NESTED_TOO_DEEPLY_REASON;
  }
  if (isConversionChildCrashedError(error)) {
    return CONVERSION_PROCESS_CRASHED_REASON;
  }
  if (error instanceof EmptyDeckError) {
    if (error.sourceFormat === 'markdown') {
      return MARKDOWN_LIKELY_LOSSY_REASON;
    }
    return emptyDeckReasonMessage(error.reason);
  }
  if (
    hasName(error, 'PythonZeroCardsError') ||
    hasName(error, 'EmptyDeckError')
  ) {
    return EMPTY_DECK_FAILURE_REASON;
  }
  if (hasName(error, 'ClaudeParseError')) {
    return CLAUDE_PARSE_FAILED_REASON;
  }
  if (hasName(error, 'DeckTooLargeError')) {
    return DECK_TOO_LARGE_REASON;
  }
  if (carriesItsOwnReason(error) || isNoHighlightsError(error)) {
    return error.message;
  }
  if (isDocxParseError(error)) {
    return DOCX_UNREADABLE_REASON;
  }
  // The worker serializes errors down to {message, name} and the multi-chunk
  // path re-wraps into a plain Error carrying only the message, so match both.
  if (
    error instanceof Error &&
    (error.name === 'AiCreditsExhaustedError' ||
      error.message.includes("You're out of AI credits"))
  ) {
    return error.message;
  }
  if (
    error instanceof ClaudeLargeSectionError ||
    hasName(error, 'ClaudeLargeSectionError')
  ) {
    return (error as Error).message;
  }
  if (error instanceof Error && /already an Anki deck/.test(error.message)) {
    return error.message;
  }
  if (
    error instanceof EmptyContentError ||
    hasName(error, 'EmptyContentError')
  ) {
    return (error as Error).message;
  }
  if (
    (error instanceof FileConversionError ||
      hasName(error, 'FileConversionError')) &&
    (error as Error).message === CONVERSION_TRUNCATED_MESSAGE
  ) {
    return (error as Error).message;
  }
  // The upload path's deck writer has no job ID, so its crash message names
  // none; the job is known here.
  if (error instanceof PythonExitError && jobId != null) {
    return pythonExitMessage(error.kind, jobId);
  }
  if (error instanceof PythonExitError || hasName(error, 'PythonExitError')) {
    return (error as Error).message;
  }
  if (isColumnsAmbiguousError(error)) {
    return buildColumnsAmbiguousReason(error.columns);
  }
  if (isNotionUnauthorizedError(error)) {
    return NOTION_TOKEN_EXPIRED_REASON;
  }
  if (hasCode(error, 'PARSER_CRASH')) {
    return "Couldn't read this file. It may be malformed or use a structure we don't recognise yet. Try re-exporting from the source app, or send the file to support@2anki.net.";
  }
  if (hasCode(error, 'WORKER_TIMEOUT')) {
    return 'This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images.';
  }
  if (isRateLimited(error)) {
    return 'Notion is rate-limiting us right now. Wait a minute and convert again.';
  }
  if (
    error instanceof APIResponseError &&
    error.code === APIErrorCode.ObjectNotFound
  ) {
    return "We couldn't open that Notion page. Share it with the 2anki integration in Notion, then try again.";
  }
  if (isNotionDatabaseNotPageError(error)) {
    return NOTION_DATABASE_NOT_PAGE_REASON;
  }
  if (hasCode(error, 'APKG_TOO_LARGE')) {
    return "This deck is over Anki's 100 MB upload limit. Split it by toggling fewer pages, or upload directly to Anki desktop.";
  }
  if (hasCode(error, 'ZIP_INVALID') || hasName(error, 'IncompleteZipError')) {
    return (error as Error).message;
  }
  if (isLockedPdfError(error)) {
    return 'This PDF is password-protected. Remove the password and try again.';
  }
  if (isUnreadablePdfError(error)) {
    return PDF_UNREADABLE_REASON;
  }
  if (isPageLimitError(error)) {
    return error.message;
  }
  return genericFailureReason(jobId);
}
