import { CONVERSION_TRUNCATED_MESSAGE } from '../../infrastracture/adapters/fileConversion/claudeFileConversion';
import { isExpectedClientFault } from '../misc/isExpectedClientFault';
import { MINDMAP_FILE_UNREADABLE } from '../parser/parsers/MindmapFileUnreadableError';
import { isPdfFallbackChoiceSentinel } from '../pdf/pdfFallbackChoice';
import { isPdfPasswordSentinel } from '../pdf/pdfPasswordSentinel';
import { ZIP_TOO_LARGE_ERROR_NAMES } from '../zip/zipTooLargeErrors';

// Uploads convert in a worker that serialises an error down to { message, name },
// so these states are matched by name and message and never by instanceof.
// Exported so jobFailureReason's guard test can assert every entry resolves to
// its own copy on the async path rather than the generic fallback.
export const EXPECTED_ERROR_NAMES = new Set([
  'EmptyDeckError',
  'EmptyContentError',
  'PythonZeroCardsError',
  'ClaudeParseError',
  'ClaudeLargeSectionError',
  'ClaudeRefusalError',
  'ImageOnlyContentError',
  'DeckTooLargeError',
  'IncompleteZipError',
  'ZipRecoveryTooLargeError',
  ...ZIP_TOO_LARGE_ERROR_NAMES,
  'EpubNoAnnotationsError',
  'EpubTooLargeError',
  'NotionDatabaseColumnsError',
  'InvalidPDFException',
  'WordDocumentTooLongError',
  'HtmlTooLargeToParseError',
  'HtmlNestedTooDeeplyError',
  'NotAPowerPointFileError',
  'AiProviderUnavailableError',
  'AiProviderChangedError',
  MINDMAP_FILE_UNREADABLE,
]);

export const EXPECTED_MESSAGE_PATTERNS = [
  /^docx_parse_failed/,
  /^pdfinfo_failed/,
  /^pdfinfo_password/,
  /already an Anki deck/,
  /no highlighted passages/,
  /^No highlights found/,
];

export function isExpectedUploadState(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    EXPECTED_ERROR_NAMES.has(err.name) ||
    err.message === CONVERSION_TRUNCATED_MESSAGE ||
    isPdfPasswordSentinel(err.message) ||
    isPdfFallbackChoiceSentinel(err.message) ||
    EXPECTED_MESSAGE_PATTERNS.some((pattern) => pattern.test(err.message)) ||
    isExpectedClientFault(err)
  );
}
