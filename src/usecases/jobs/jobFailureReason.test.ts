import { AI_PROVIDER_CHANGED_MESSAGE } from '../../lib/claude/providers/AiProviderChangedError';
import { AI_PROVIDER_UNAVAILABLE_MESSAGE } from '../../lib/claude/providers/AiProviderUnavailableError';
import { NotAPowerPointFileError } from '../../infrastracture/adapters/fileConversion/ConvertPPTToPDF';
import {
  APIResponseError,
  APIErrorCode,
  UnknownHTTPResponseError,
} from '@notionhq/client';
import { buildPythonExitError } from '../../lib/anki/buildPythonExitError';
import { parseBrainstormsJson } from '../../lib/parser/parsers/parseBrainstormsJson';
import { parseOpml } from '../../lib/parser/parsers/parseOpml';
import { PYTHON_ZERO_CARDS_MESSAGE } from '../../lib/anki/PythonZeroCardsError';
import {
  ClaudeLargeSectionError,
  EMPTY_CONTENT_UPLOAD_MESSAGE,
  EmptyContentError,
  LARGE_SECTION_USER_MESSAGE,
} from '../../lib/claude/ClaudeService';
import { CONVERSION_TRUNCATED_MESSAGE } from '../../infrastracture/adapters/fileConversion/claudeFileConversion';
import { EmptyDeckError } from './EmptyDeckError';
import { buildPdfPasswordSentinel } from '../../lib/pdf/pdfPasswordSentinel';
import {
  EXPECTED_ERROR_NAMES,
  EXPECTED_MESSAGE_PATTERNS,
} from '../../lib/upload/isExpectedUploadState';
import {
  CLAUDE_REFUSAL_USER_MESSAGE,
  IMAGE_ONLY_USER_MESSAGE,
} from '../../lib/claude/ClaudeService';
import {
  CLAUDE_PARSE_FAILED_REASON,
  COLUMNS_AMBIGUOUS_PREFIX,
  CONVERSION_OUT_OF_MEMORY_REASON,
  CONVERSION_PROCESS_CRASHED_REASON,
  DECK_TOO_LARGE_REASON,
  DOCX_UNREADABLE_REASON,
  EMPTY_DECK_FAILURE_REASON,
  EMPTY_DECK_ALL_FILTERED_REASON,
  EMPTY_DECK_NO_CONTENT_REASON,
  EMPTY_DECK_NOTION_EMPTY_PAGE_REASON,
  EMPTY_DECK_EMPTY_ANSWERS_REASON,
  EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
  EMPTY_DECK_TRUNCATED_REASON,
  EMPTY_DECK_NOT_SHARED_REASON,
  MARKDOWN_LIKELY_LOSSY_REASON,
  NOTION_TOKEN_EXPIRED_REASON,
  NOTION_DATABASE_NOT_PAGE_REASON,
  isNotionUnauthorizedError,
  jobFailureReasonCode,
  jobFailureReasonFromError,
  notionEmptyDeckReasonMessage,
  PDF_UNREADABLE_REASON,
} from './jobFailureReason';
import { DAMAGED_ZIP_MESSAGE } from '../../lib/zip/damagedZipMessage';
import { RECOVERY_TOO_LARGE_MESSAGE } from '../../lib/zip/fallback/ZipRecoveryTooLargeError';
import {
  ZipDecompressedTooLargeError,
  ZipTextTooLargeError,
  ZipTooManyEntriesError,
} from '../../lib/zip/zipTooLargeErrors';
import { EpubTooManyEntriesError } from '../../lib/vocab/EpubWalker';
import {
  ConversionChildCrashedError,
  ConversionQueueRefusedError,
} from '../../lib/workerTermination';
import {
  serializeTaskError,
  rebuildTaskError,
} from '../../lib/conversionChildProtocol';
import { PDF_EXCEEDS_MAX_PAGE_LIMIT } from '../../infrastracture/adapters/fileConversion/convertPDFToImages';

function makeUnauthorizedError(): APIResponseError {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, {
    name: 'APIResponseError',
    message: 'Unauthorized',
    code: APIErrorCode.Unauthorized,
    status: 401,
  });
  return err;
}

function makeUnknownHttpError(status: number): UnknownHTTPResponseError {
  return Object.assign(Object.create(UnknownHTTPResponseError.prototype), {
    name: 'UnknownHTTPResponseError',
    message: 'error code: 1015',
    code: 'notionhq_client_response_error',
    status,
  });
}

function makeAPIResponseError(code: string, status: number): APIResponseError {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, { name: 'APIResponseError', message: code, code, status });
  return err;
}

describe('conversion process crash', () => {
  const crash = new ConversionChildCrashedError({
    exitCode: 137,
    signal: null,
    lastRssBytes: 2_000_000_000,
    reason: 'conversion_process_crashed',
  });

  it('maps a child crash to the conversion_process_crashed code', () => {
    expect(jobFailureReasonCode(crash)).toBe('conversion_process_crashed');
  });

  it('gives the user the crash reason, not the generic fallback', () => {
    expect(jobFailureReasonFromError(crash, 'job-crash')).toBe(
      CONVERSION_PROCESS_CRASHED_REASON
    );
  });
});

describe('conversion process out of memory', () => {
  const outOfMemory = new ConversionChildCrashedError({
    exitCode: null,
    signal: 'SIGABRT',
    lastRssBytes: 1_200_000_000,
    reason: 'conversion_process_crashed',
  });

  it('maps a child that ran out of heap to the conversion_out_of_memory code', () => {
    expect(jobFailureReasonCode(outOfMemory)).toBe('conversion_out_of_memory');
  });

  it('tells the user to split the file', () => {
    expect(jobFailureReasonFromError(outOfMemory, 'job-oom')).toBe(
      'This file is too large to convert in one go. Split it into smaller files and convert each one separately.'
    );
  });
});

describe('jobFailureReasonFromError', () => {
  it('never puts the stack of an error rebuilt from the upload worker in the reason', () => {
    const rebuilt = Object.assign(
      new Error("Cannot read properties of undefined (reading '0')"),
      { name: 'TypeError' }
    );
    rebuilt.stack =
      "TypeError: Cannot read properties of undefined (reading '0')\n" +
      '    at firstCell (/app/src/lib/parser/tables.ts:12:3)';

    expect(jobFailureReasonFromError(rebuilt, 'job-1')).toBe(
      "Something went wrong on our end converting this file. Job ID job-1. Check status at 2anki.net/status — if everything's green, email support@2anki.net with the job ID."
    );
  });

  it.each([
    [
      'Error',
      'insert into "jobs" ("owner") values ($1) - duplicate key value violates unique constraint "jobs_pkey"',
    ],
    ['Error', 'connect ECONNREFUSED 10.0.0.7:5432'],
    ['Error', "ENOENT: no such file or directory, open '/tmp/ws-91/deck.apkg'"],
    [
      'APIError',
      '529 {"type":"error","error":{"type":"overloaded_error"},"request_id":"req_internal_1"}',
    ],
    ['Error', 'Traceback (most recent call last):\n  File "create_deck.py"'],
  ])(
    'stores the generic reason, not the text, for a raw %s: %s',
    (name, message) => {
      const reason = jobFailureReasonFromError(
        rehydrated(name, message),
        'job-1'
      );

      expect(reason).toBe(
        "Something went wrong on our end converting this file. Job ID job-1. Check status at 2anki.net/status — if everything's green, email support@2anki.net with the job ID."
      );
    }
  );

  it('stores the damaged-zip sentence for a damaged zip rebuilt from the upload worker', () => {
    const rebuilt = Object.assign(new Error(DAMAGED_ZIP_MESSAGE), {
      name: 'IncompleteZipError',
    });

    expect(jobFailureReasonCode(rebuilt)).toBe('zip_invalid');
    expect(jobFailureReasonFromError(rebuilt, 'job-1')).toBe(
      DAMAGED_ZIP_MESSAGE
    );
  });

  it('stores the too-large sentence for a recovery stopped by its budget', () => {
    const rebuilt = Object.assign(new Error(RECOVERY_TOO_LARGE_MESSAGE), {
      name: 'ZipRecoveryTooLargeError',
    });

    expect(jobFailureReasonCode(rebuilt)).toBe('zip_recovery_too_large');
    expect(jobFailureReasonFromError(rebuilt, 'job-1')).toBe(
      RECOVERY_TOO_LARGE_MESSAGE
    );
  });

  it.each([
    new ZipTooManyEntriesError(200_000),
    new ZipDecompressedTooLargeError(4 * 1024 * 1024 * 1024),
    new ZipTextTooLargeError(1024 * 1024 * 1024),
  ])(
    'stores the too-large sentence for a zip over a ceiling, rebuilt from the upload worker: %s',
    (error) => {
      const rebuilt = Object.assign(new Error(error.message), {
        name: error.name,
      });

      expect(jobFailureReasonCode(rebuilt)).toBe('zip_recovery_too_large');
      expect(jobFailureReasonFromError(rebuilt, 'job-1')).toBe(error.message);
    }
  );

  it('stores the too-many-files sentence for an EPUB over the entry ceiling', () => {
    const error = new EpubTooManyEntriesError(200_000);
    const rebuilt = Object.assign(new Error(error.message), {
      name: error.name,
    });

    expect(jobFailureReasonCode(error)).toBe('epub_too_large');
    expect(jobFailureReasonCode(rebuilt)).toBe('epub_too_large');
    expect(jobFailureReasonFromError(rebuilt, 'job-1')).toBe(
      'EPUB holds too many files (over 200000). Try a smaller EPUB or contact support for an exemption.'
    );
  });

  it('returns the EmptyDeckError reason unchanged', () => {
    const reason = jobFailureReasonFromError(new EmptyDeckError(), 'job-1');
    expect(reason).toBe(EMPTY_DECK_FAILURE_REASON);
  });

  it('surfaces the out-of-credits message by rehydrated name', () => {
    const err = new Error(
      "You're out of AI credits. They come back when your allowance resets."
    );
    err.name = 'AiCreditsExhaustedError';
    expect(jobFailureReasonFromError(err, 'job-9')).toBe(err.message);
  });

  it('surfaces the out-of-credits message when re-wrapped as a plain Error', () => {
    const err = new Error(
      "You're out of AI credits. They come back when your allowance resets."
    );
    expect(jobFailureReasonFromError(err, 'job-10')).toBe(err.message);
  });

  it('surfaces the actionable large-section message instead of a generic reason', () => {
    const reason = jobFailureReasonFromError(
      new ClaudeLargeSectionError(),
      'job-2'
    );
    expect(reason).toBe(LARGE_SECTION_USER_MESSAGE);
    expect(reason).not.toContain('Something went wrong');
    expect(jobFailureReasonCode(new ClaudeLargeSectionError())).toBe(
      'claude_large_section'
    );
  });

  it('keeps the ops-matched empty-deck prefix intact', () => {
    expect(
      EMPTY_DECK_FAILURE_REASON.startsWith('No cards in this deck yet.')
    ).toBe(true);
  });

  it('returns MARKDOWN_LIKELY_LOSSY_REASON for EmptyDeckError with markdown sourceFormat', () => {
    const reason = jobFailureReasonFromError(
      new EmptyDeckError('markdown'),
      'job-md'
    );
    expect(reason).toBe(MARKDOWN_LIKELY_LOSSY_REASON);
  });

  it('returns EMPTY_DECK_FAILURE_REASON for EmptyDeckError without sourceFormat', () => {
    const reason = jobFailureReasonFromError(new EmptyDeckError(), 'job-html');
    expect(reason).toBe(EMPTY_DECK_FAILURE_REASON);
  });

  it('returns the all_filtered message for a cherry-filtered empty deck', () => {
    const reason = jobFailureReasonFromError(
      new EmptyDeckError(undefined, 'all_filtered'),
      'job-cherry'
    );
    expect(reason).toBe(EMPTY_DECK_ALL_FILTERED_REASON);
    expect(reason.startsWith('No cards in this deck yet.')).toBe(true);
    expect(reason).toContain('🍒');
  });

  it('returns the no_content message for an empty-text upload', () => {
    const reason = jobFailureReasonFromError(
      new EmptyDeckError(undefined, 'no_content'),
      'job-empty'
    );
    expect(reason).toBe(EMPTY_DECK_NO_CONTENT_REASON);
    expect(reason.startsWith('No cards in this deck yet.')).toBe(true);
  });

  it('keeps the markers the web ConversionResult keys its localized copy off', () => {
    expect(EMPTY_DECK_ALL_FILTERED_REASON).toContain('card filter removed');
    expect(EMPTY_DECK_NO_CONTENT_REASON).toContain('no text we could read');
  });

  it('still codes every empty-deck reason as empty_deck for the funnel', () => {
    expect(
      jobFailureReasonCode(new EmptyDeckError(undefined, 'all_filtered'))
    ).toBe('empty_deck');
    expect(
      jobFailureReasonCode(new EmptyDeckError(undefined, 'no_content'))
    ).toBe('empty_deck');
  });

  it('returns the PythonExitError message verbatim (no "Technical error" prefix)', () => {
    const pythonError = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: "Unsupported 'data_source'!",
      jobId: 'job-py',
    });
    const reason = jobFailureReasonFromError(pythonError, 'job-py');
    expect(reason).toBe(pythonError.message);
    expect(reason).not.toMatch(/^Technical error/);
  });

  it('names the job in an unclassified deck-writer crash built without one', () => {
    const pythonError = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: "KeyError: 'Front'",
    });

    const reason = jobFailureReasonFromError(pythonError, 'job-abc');

    expect(reason).toBe(
      "Something went wrong on our end converting this page. Email support@2anki.net with job ID job-abc and we'll take a look."
    );
  });

  it('keeps the message of an unclassified crash that already named its job', () => {
    const pythonError = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: "KeyError: 'Front'",
      jobId: 'page-123',
    });

    expect(jobFailureReasonFromError(pythonError, 'page-123')).toBe(
      pythonError.message
    );
  });

  it.each([
    [
      'invalid markup',
      'UserWarning: Field contained the following invalid HTML tags',
      1,
    ],
    ['an unsupported Notion view', "Unsupported 'data_source'!", 1],
    ['running out of memory', 'Killed', 137],
    ['a slash in the title', "FileNotFoundError: [Errno 2] -> 'a/b.apkg'", 1],
  ])(
    'keeps the fixed message of a crash caused by %s',
    (_label, stderr, code) => {
      const pythonError = buildPythonExitError({ code, stdout: '', stderr });

      expect(jobFailureReasonFromError(pythonError, 'job-abc')).toBe(
        pythonError.message
      );
    }
  );

  it('keeps the crash message when no job ID is known', () => {
    const pythonError = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: "KeyError: 'Front'",
    });

    expect(jobFailureReasonFromError(pythonError)).toBe(pythonError.message);
  });

  it('returns the generic fallback with job ID for an unknown error', () => {
    const reason = jobFailureReasonFromError(new Error('boom'), 'job-xyz');
    expect(reason).toContain('job-xyz');
    expect(reason).toContain('2anki.net/status');
    expect(reason).toContain('support@2anki.net');
  });

  it('encodes COLUMNS_AMBIGUOUS error with columns and suggested mapping', () => {
    const err = new Error('ambiguous') as Error & {
      code?: string;
      columns?: string[];
    };
    err.code = 'NOTION_DATABASE_COLUMNS_AMBIGUOUS';
    err.columns = ['Term', 'Definition', 'Notes'];
    const reason = jobFailureReasonFromError(err, 'job-amb');
    expect(reason.startsWith(COLUMNS_AMBIGUOUS_PREFIX)).toBe(true);
    const parsed = JSON.parse(
      reason.slice(COLUMNS_AMBIGUOUS_PREFIX.length)
    ) as {
      columns: string[];
      suggested: { frontField: string | null; backField: string | null };
    };
    expect(parsed.columns).toEqual(['Term', 'Definition', 'Notes']);
    expect(parsed.suggested.frontField).toBe('Term');
    expect(parsed.suggested.backField).toBe('Definition');
  });

  it('encodes COLUMNS_AMBIGUOUS with null suggestions when no canonical match', () => {
    const err = new Error('ambiguous') as Error & {
      code?: string;
      columns?: string[];
    };
    err.code = 'NOTION_DATABASE_COLUMNS_AMBIGUOUS';
    err.columns = ['Col1', 'Col2', 'Col3'];
    const reason = jobFailureReasonFromError(err, 'job-no-suggest');
    expect(reason.startsWith(COLUMNS_AMBIGUOUS_PREFIX)).toBe(true);
    const parsed = JSON.parse(
      reason.slice(COLUMNS_AMBIGUOUS_PREFIX.length)
    ) as {
      columns: string[];
      suggested: { frontField: string | null; backField: string | null };
    };
    expect(parsed.columns).toEqual(['Col1', 'Col2', 'Col3']);
    expect(parsed.suggested.frontField).toBeNull();
    expect(parsed.suggested.backField).toBeNull();
  });

  it('returns NOTION_TOKEN_EXPIRED_REASON for an APIResponseError with unauthorized code', () => {
    const reason = jobFailureReasonFromError(
      makeUnauthorizedError(),
      'job-unauth'
    );
    expect(reason).toBe(NOTION_TOKEN_EXPIRED_REASON);
  });

  it('isNotionUnauthorizedError returns true for an unauthorized APIResponseError', () => {
    expect(isNotionUnauthorizedError(makeUnauthorizedError())).toBe(true);
  });

  it('isNotionUnauthorizedError returns false for a non-unauthorized APIResponseError', () => {
    const err = Object.create(APIResponseError.prototype) as APIResponseError;
    Object.assign(err, {
      name: 'APIResponseError',
      message: 'Not Found',
      code: 'object_not_found',
      status: 404,
    });
    expect(isNotionUnauthorizedError(err)).toBe(false);
  });

  it('isNotionUnauthorizedError returns false for a plain Error', () => {
    expect(isNotionUnauthorizedError(new Error('boom'))).toBe(false);
  });

  it('never produces a string starting with "Technical error"', () => {
    const reasons = [
      jobFailureReasonFromError(new EmptyDeckError(), 'j1'),
      jobFailureReasonFromError(
        buildPythonExitError({
          code: 1,
          stdout: '',
          stderr:
            'UserWarning: Field contained the following invalid HTML tags',
          jobId: 'j2',
        }),
        'j2'
      ),
      jobFailureReasonFromError(
        buildPythonExitError({
          code: 137,
          stdout: '',
          stderr: '',
          jobId: 'j3',
        }),
        'j3'
      ),
      jobFailureReasonFromError(new Error('mystery'), 'j4'),
      jobFailureReasonFromError('string error', 'j5'),
      jobFailureReasonFromError(undefined, 'j6'),
    ];
    for (const reason of reasons) {
      expect(reason).not.toMatch(/^Technical error/);
    }
  });

  it('classifies PARSER_CRASH code as parser crash message', () => {
    const err = new Error('unexpected') as Error & { code?: string };
    err.code = 'PARSER_CRASH';
    const reason = jobFailureReasonFromError(err, 'job-pc');
    expect(reason).toContain('malformed or use a structure');
    expect(reason).toContain('support@2anki.net');
  });

  it('classifies WORKER_TIMEOUT error name as timeout message', () => {
    const err = new Error('timed out') as Error & { code?: string };
    err.code = 'WORKER_TIMEOUT';
    const reason = jobFailureReasonFromError(err, 'job-wt');
    expect(reason).toContain('time budget');
    expect(reason).toContain('smaller pieces');
  });

  it('classifies APIResponseError rate_limited as rate limit message', () => {
    const err = makeAPIResponseError(APIErrorCode.RateLimited, 429);
    const reason = jobFailureReasonFromError(err, 'job-rl');
    expect(reason).toContain('rate-limiting');
    expect(reason).toContain('Wait a minute');
  });

  it('gives a 429 without a Notion error body the rate limit message', () => {
    expect(jobFailureReasonFromError(makeUnknownHttpError(429), 'job-rl')).toBe(
      'Notion is rate-limiting us right now. Wait a minute and convert again.'
    );
  });

  it('classifies APIResponseError object_not_found as page not found message', () => {
    const err = makeAPIResponseError(APIErrorCode.ObjectNotFound, 404);
    const reason = jobFailureReasonFromError(err, 'job-nf');
    expect(reason).toContain("couldn't open that Notion page");
    expect(reason).toContain('Share it with the 2anki integration');
  });

  it('classifies a database-not-page validation_error as the database reason', () => {
    const err = {
      code: 'validation_error',
      message: 'x is a database, not a page',
    };
    expect(jobFailureReasonFromError(err, 'job-db')).toBe(
      NOTION_DATABASE_NOT_PAGE_REASON
    );
  });

  it('classifies APKG_TOO_LARGE code as size limit message', () => {
    const err = new Error('too large') as Error & { code?: string };
    err.code = 'APKG_TOO_LARGE';
    const reason = jobFailureReasonFromError(err, 'job-tl');
    expect(reason).toContain('100 MB');
    expect(reason).toContain('upload limit');
  });

  it('passes an IncompleteZipError message through to the user', () => {
    const err = new Error(
      'This zip file is incomplete — it ends before its file index, which usually means it was still downloading or syncing when it was uploaded. Wait for the download to finish, then upload it again.'
    ) as Error & { code?: string };
    err.code = 'ZIP_INVALID';
    const reason = jobFailureReasonFromError(err, 'job-zi');
    expect(reason).toContain('incomplete');
    expect(reason).toContain('upload it again');
  });

  it('matches an IncompleteZipError by name after the worker boundary strips the code', () => {
    const err = new Error('This zip file is incomplete — truncated upload.');
    err.name = 'IncompleteZipError';
    const reason = jobFailureReasonFromError(err, 'job-zi2');
    expect(reason).toBe('This zip file is incomplete — truncated upload.');
  });

  it('classifies pdfinfo_password error prefix as password-protected message', () => {
    const err = new Error('pdfinfo_password: encrypted');
    const reason = jobFailureReasonFromError(err, 'job-pp');
    expect(reason).toContain('password-protected');
    expect(reason).toContain('Remove the password');
  });

  it('classifies the PDF password sentinel from the async path as password-protected', () => {
    const err = new Error(buildPdfPasswordSentinel('lecture.pdf'));
    const reason = jobFailureReasonFromError(err, 'job-sentinel');
    expect(reason).toBe(
      'This PDF is password-protected. Remove the password and try again.'
    );
  });

  it('generic fallback includes status link', () => {
    const reason = jobFailureReasonFromError(
      new Error('some unknown error'),
      'job-unk'
    );
    expect(reason).toContain('2anki.net/status');
  });
});

describe('jobFailureReasonCode', () => {
  function withCode(code: string): Error & { code?: string } {
    const err = new Error(code) as Error & { code?: string };
    err.code = code;
    return err;
  }

  it('maps EmptyDeckError to empty_deck', () => {
    expect(jobFailureReasonCode(new EmptyDeckError())).toBe('empty_deck');
  });

  it('maps markdown EmptyDeckError to markdown_likely_lossy', () => {
    expect(jobFailureReasonCode(new EmptyDeckError('markdown'))).toBe(
      'markdown_likely_lossy'
    );
  });

  it('maps PythonExitError to python_crash', () => {
    const err = buildPythonExitError({
      code: 1,
      stdout: '',
      stderr: 'traceback',
      jobId: 'job-py',
    });
    expect(jobFailureReasonCode(err)).toBe('python_crash');
  });

  it('maps an unauthorized Notion error to notion_token_expired', () => {
    expect(jobFailureReasonCode(makeUnauthorizedError())).toBe(
      'notion_token_expired'
    );
  });

  it('maps a COLUMNS_AMBIGUOUS error to columns_ambiguous', () => {
    const err = new Error('ambiguous') as Error & {
      code?: string;
      columns?: string[];
    };
    err.code = 'NOTION_DATABASE_COLUMNS_AMBIGUOUS';
    err.columns = ['Term', 'Definition'];
    expect(jobFailureReasonCode(err)).toBe('columns_ambiguous');
  });

  it.each([
    ['PARSER_CRASH', 'parser_crash'],
    ['WORKER_TIMEOUT', 'worker_timeout'],
    ['APKG_TOO_LARGE', 'apkg_too_large'],
    ['ZIP_INVALID', 'zip_invalid'],
  ] as const)('maps %s code to %s', (code, expected) => {
    expect(jobFailureReasonCode(withCode(code))).toBe(expected);
  });

  it('maps a Notion rate-limited error to notion_rate_limited', () => {
    expect(
      jobFailureReasonCode(makeAPIResponseError(APIErrorCode.RateLimited, 429))
    ).toBe('notion_rate_limited');
  });

  it.each([
    [429, 'notion_rate_limited'],
    [502, 'unknown'],
  ])('maps a %i without a Notion error body to %s', (status, expected) => {
    expect(jobFailureReasonCode(makeUnknownHttpError(status))).toBe(expected);
  });

  it('maps a Notion object-not-found error to notion_not_found', () => {
    expect(
      jobFailureReasonCode(
        makeAPIResponseError(APIErrorCode.ObjectNotFound, 404)
      )
    ).toBe('notion_not_found');
  });

  it('maps a database-not-page validation_error to notion_database_not_page', () => {
    expect(
      jobFailureReasonCode({
        code: 'validation_error',
        message: 'x is a database, not a page',
      })
    ).toBe('notion_database_not_page');
  });

  it('maps a pdfinfo_password error to pdf_password', () => {
    expect(jobFailureReasonCode(new Error('pdfinfo_password: encrypted'))).toBe(
      'pdf_password'
    );
  });

  it('maps the PDF password sentinel to pdf_password', () => {
    expect(
      jobFailureReasonCode(new Error(buildPdfPasswordSentinel('lecture.pdf')))
    ).toBe('pdf_password');
  });

  it('maps a pdf.js InvalidPDFException to pdf_unreadable with the PDF copy', () => {
    const error = rehydrated('InvalidPDFException', 'Invalid PDF structure');
    expect(jobFailureReasonCode(error)).toBe('pdf_unreadable');
    expect(jobFailureReasonFromError(error, 'job-1')).toBe(
      PDF_UNREADABLE_REASON
    );
  });

  it('maps a pdfinfo_failed error to pdf_unreadable', () => {
    expect(jobFailureReasonCode(new Error('pdfinfo_failed: corrupt'))).toBe(
      'pdf_unreadable'
    );
  });

  it('gives a file over the free page limit its own reason, not the generic fallback', () => {
    const error = new Error(PDF_EXCEEDS_MAX_PAGE_LIMIT);
    expect(jobFailureReasonCode(error)).toBe('pdf_page_limit');
    expect(jobFailureReasonFromError(error, 'job-1')).toBe(
      PDF_EXCEEDS_MAX_PAGE_LIMIT
    );
  });

  it('tells a file over the free page limit how to get under it', () => {
    expect(PDF_EXCEEDS_MAX_PAGE_LIMIT).toBe(
      'This file has more than 100 pages, over the limit without a plan. Split it into parts of 100 pages or fewer and convert each one, or choose a plan to convert it in one go.'
    );
  });

  it('maps an unclassified error to unknown', () => {
    expect(jobFailureReasonCode(new Error('mystery'))).toBe('unknown');
    expect(jobFailureReasonCode('string error')).toBe('unknown');
    expect(jobFailureReasonCode(undefined)).toBe('unknown');
  });
});

describe('jobFailureReasonFromError on worker-flattened errors', () => {
  // The upload worker serialises errors to { message, name } and
  // GeneratePackagesUseCase rebuilds a plain Error, so every instanceof and
  // code check below sees a bare Error. These assert the reason still resolves
  // from the name that survived the boundary.
  function flatten(name: string, message: string): Error {
    const e = new Error(message);
    e.name = name;
    return e;
  }

  it('maps a flattened PythonZeroCardsError to the empty-deck reason', () => {
    const flat = flatten('PythonZeroCardsError', PYTHON_ZERO_CARDS_MESSAGE);
    expect(jobFailureReasonFromError(flat)).toBe(EMPTY_DECK_FAILURE_REASON);
    expect(jobFailureReasonCode(flat)).toBe('empty_deck');
  });

  it('keeps the large-section message when the class was flattened', () => {
    expect(
      jobFailureReasonFromError(
        flatten('ClaudeLargeSectionError', LARGE_SECTION_USER_MESSAGE)
      )
    ).toBe(LARGE_SECTION_USER_MESSAGE);
  });

  it('keeps the empty-content message on a live instance', () => {
    const error = new EmptyContentError(EMPTY_CONTENT_UPLOAD_MESSAGE);
    expect(jobFailureReasonFromError(error)).toBe(EMPTY_CONTENT_UPLOAD_MESSAGE);
    expect(jobFailureReasonCode(error)).toBe('empty_content');
  });

  it('keeps the empty-content message when the class was flattened', () => {
    const flat = flatten('EmptyContentError', EMPTY_CONTENT_UPLOAD_MESSAGE);
    expect(jobFailureReasonFromError(flat)).toBe(EMPTY_CONTENT_UPLOAD_MESSAGE);
    expect(jobFailureReasonCode(flat)).toBe('empty_content');
  });

  it('keeps the python exit message when the class was flattened', () => {
    expect(
      jobFailureReasonFromError(flatten('PythonExitError', 'genanki blew up'))
    ).toBe('genanki blew up');
  });

  it('keeps the python exit message when the class was flattened and a job ID is known', () => {
    expect(
      jobFailureReasonFromError(
        flatten('PythonExitError', 'genanki blew up'),
        'job-abc'
      )
    ).toBe('genanki blew up');
  });

  it('keeps the truncation message when the class was flattened', () => {
    expect(
      jobFailureReasonFromError(
        flatten('FileConversionError', CONVERSION_TRUNCATED_MESSAGE)
      )
    ).toBe(CONVERSION_TRUNCATED_MESSAGE);
  });

  it('does not leak an arbitrary FileConversionError message', () => {
    const reason = jobFailureReasonFromError(
      flatten(
        'FileConversionError',
        'Streaming is required for operations that may take longer than 10 minutes. See https://github.com/anthropics/anthropic-sdk-typescript#long-requests'
      ),
      'job-1'
    );
    expect(reason).not.toMatch(/anthropic-sdk-typescript/);
    expect(reason).toMatch(/Something went wrong on our end/);
  });

  it('does not leak a raw library error message', () => {
    const reason = jobFailureReasonFromError(
      new Error('ECONNRESET at TLSSocket._onTimeout (node:net:1234)'),
      'job-2'
    );
    expect(reason).not.toMatch(/TLSSocket/);
    expect(reason).toMatch(/Job ID job-2/);
  });
});

describe('jobFailureReasonFromError — Anki deck uploads', () => {
  it('passes the already-an-Anki-deck message through to the user', () => {
    const message =
      "This zip contains an Anki package, so it's already an Anki deck. 2anki converts source files like Notion HTML exports, not existing decks.";
    expect(jobFailureReasonFromError(new Error(message), 'job-1')).toBe(
      message
    );
  });
});

// The upload worker hands GeneratePackagesUseCase a plain Error carrying only
// { name, message }, so every expected state must resolve by name or message.
function rehydrated(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

const GENERIC_FALLBACK = 'Something went wrong on our end';

const NOT_A_POWERPOINT_MESSAGE = new NotAPowerPointFileError().message;
const EPUB_TOO_LARGE_MESSAGE =
  'EPUB is too large (30000000 bytes, max 20971520). Try a smaller EPUB or contact support for an exemption.';
const EPUB_NO_HIGHLIGHTS_MESSAGE =
  'This EPUB contains no highlighted passages. Highlight passages in your e-reader first, then re-upload.';
const CLIPPINGS_NO_HIGHLIGHTS_MESSAGE =
  'No highlights found in My Clippings.txt. The file may contain only bookmarks or notes.';

describe('jobFailureReason — expected upload states on the async path', () => {
  it.each([
    [
      'ClaudeParseError',
      'claude_parse_failed',
      CLAUDE_PARSE_FAILED_REASON,
      'claude_parse_failed',
    ],
    [
      'DeckTooLargeError',
      'Deck too large to serialize',
      DECK_TOO_LARGE_REASON,
      'deck_too_large',
    ],
    [
      'ImageOnlyContentError',
      IMAGE_ONLY_USER_MESSAGE,
      IMAGE_ONLY_USER_MESSAGE,
      'image_only',
    ],
    [
      'EpubTooLargeError',
      EPUB_TOO_LARGE_MESSAGE,
      EPUB_TOO_LARGE_MESSAGE,
      'epub_too_large',
    ],
    [
      'EpubNoAnnotationsError',
      EPUB_NO_HIGHLIGHTS_MESSAGE,
      EPUB_NO_HIGHLIGHTS_MESSAGE,
      'no_highlights',
    ],
    [
      'Error',
      CLIPPINGS_NO_HIGHLIGHTS_MESSAGE,
      CLIPPINGS_NO_HIGHLIGHTS_MESSAGE,
      'no_highlights',
    ],
    [
      'Error',
      'docx_parse_failed: End of data reached',
      DOCX_UNREADABLE_REASON,
      'docx_unreadable',
    ],
    [
      'ClaudeRefusalError',
      CLAUDE_REFUSAL_USER_MESSAGE,
      CLAUDE_REFUSAL_USER_MESSAGE,
      'claude_refusal',
    ],
    [
      'NotAPowerPointFileError',
      NOT_A_POWERPOINT_MESSAGE,
      NOT_A_POWERPOINT_MESSAGE,
      'not_a_powerpoint',
    ],
    [
      'AiProviderUnavailableError',
      AI_PROVIDER_UNAVAILABLE_MESSAGE,
      AI_PROVIDER_UNAVAILABLE_MESSAGE,
      'ai_provider_unavailable',
    ],
    [
      'AiProviderChangedError',
      AI_PROVIDER_CHANGED_MESSAGE,
      AI_PROVIDER_CHANGED_MESSAGE,
      'ai_provider_changed',
    ],
    ['EmptyDeckError', 'No cards', EMPTY_DECK_FAILURE_REASON, 'empty_deck'],
    [
      'NotionDatabaseColumnsError',
      'This database has only one column, "Name". Add a text column for the back and fill it in, or put the card content in toggles inside each row\'s page, then convert again.',
      'This database has only one column, "Name". Add a text column for the back and fill it in, or put the card content in toggles inside each row\'s page, then convert again.',
      'notion_database_columns',
    ],
  ])(
    '%s with message "%s" stores its own copy and code',
    (name, message, expectedReason, expectedCode) => {
      const error = rehydrated(name, message);
      expect(jobFailureReasonFromError(error, 'job-1')).toBe(expectedReason);
      expect(jobFailureReasonCode(error)).toBe(expectedCode);
    }
  );

  it('classifies a rehydrated PythonExitError as a python crash', () => {
    expect(
      jobFailureReasonCode(rehydrated('PythonExitError', 'genanki exited 1'))
    ).toBe('python_crash');
  });

  it('classifies a rehydrated ClaudeLargeSectionError as a large section', () => {
    expect(
      jobFailureReasonCode(
        rehydrated('ClaudeLargeSectionError', 'section too large')
      )
    ).toBe('claude_large_section');
  });

  it.each([...EXPECTED_ERROR_NAMES])(
    'every expected error name resolves past the generic fallback: %s',
    (name) => {
      const error = rehydrated(name, `${name} happened`);
      expect(jobFailureReasonFromError(error, 'job-1')).not.toContain(
        GENERIC_FALLBACK
      );
      expect(jobFailureReasonCode(error)).not.toBe('unknown');
    }
  );

  const SAMPLE_FOR_PATTERN: Record<string, string> = {
    '^docx_parse_failed': 'docx_parse_failed: not a zip',
    '^pdfinfo_failed': 'pdfinfo_failed: exit 1',
    '^pdfinfo_password': 'pdfinfo_password: encrypted',
    'already an Anki deck': 'This zip is already an Anki deck.',
    'no highlighted passages': EPUB_NO_HIGHLIGHTS_MESSAGE,
    '^No highlights found': CLIPPINGS_NO_HIGHLIGHTS_MESSAGE,
  };

  it('has a sample message for every expected message pattern', () => {
    expect(EXPECTED_MESSAGE_PATTERNS.map((pattern) => pattern.source)).toEqual(
      Object.keys(SAMPLE_FOR_PATTERN)
    );
  });

  it.each(EXPECTED_MESSAGE_PATTERNS.map((pattern) => pattern.source))(
    'every expected message pattern resolves past the generic fallback: %s',
    (source) => {
      const error = new Error(SAMPLE_FOR_PATTERN[source]);
      expect(jobFailureReasonFromError(error, 'job-1')).not.toContain(
        GENERIC_FALLBACK
      );
      expect(jobFailureReasonCode(error)).not.toBe('unknown');
    }
  );
});

describe('notionEmptyDeckReasonMessage', () => {
  it('tells a Notion page with no blocks to check it is shared with 2anki', () => {
    expect(notionEmptyDeckReasonMessage('no_content')).toBe(
      EMPTY_DECK_NOTION_EMPTY_PAGE_REASON
    );
    expect(EMPTY_DECK_NOTION_EMPTY_PAGE_REASON).toMatch(
      /^No cards in this deck yet\. This Notion page looks empty/
    );
    expect(EMPTY_DECK_NOTION_EMPTY_PAGE_REASON).toContain('Connections');
  });

  it.each([
    ['no_toggles', EMPTY_DECK_FAILURE_REASON],
    ['unknown', EMPTY_DECK_FAILURE_REASON],
    ['all_filtered', EMPTY_DECK_ALL_FILTERED_REASON],
  ] as const)('keeps the existing %s message', (reason, message) => {
    expect(notionEmptyDeckReasonMessage(reason)).toBe(message);
  });

  it('tells a page whose toggles hold no answers to fill them in', () => {
    expect(notionEmptyDeckReasonMessage('empty_answers')).toBe(
      EMPTY_DECK_EMPTY_ANSWERS_REASON
    );
    expect(EMPTY_DECK_EMPTY_ANSWERS_REASON).toMatch(
      /^No cards in this deck yet\. Your toggles have no answer inside them/
    );
  });

  it.each([
    [
      'answers_not_loaded',
      EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
      /^No cards in this deck yet\. 2anki couldn't load the answers inside your toggles from Notion/,
    ],
    [
      'truncated',
      EMPTY_DECK_TRUNCATED_REASON,
      /^No cards in this deck yet\. The free plan reads the first 100 blocks of a page/,
    ],
    [
      'not_shared',
      EMPTY_DECK_NOT_SHARED_REASON,
      /^No cards in this deck yet\. Part of this page lives on pages 2anki can't see/,
    ],
  ] as const)(
    'names the %s cause instead of blaming the toggles',
    (reason, message, pattern) => {
      expect(notionEmptyDeckReasonMessage(reason)).toBe(message);
      expect(message).toMatch(pattern);
      expect(
        jobFailureReasonFromError(new EmptyDeckError(undefined, reason))
      ).toBe(message);
    }
  );

  it('leaves the upload no_content message about the exported file', () => {
    expect(
      jobFailureReasonFromError(new EmptyDeckError(undefined, 'no_content'))
    ).toBe(EMPTY_DECK_NO_CONTENT_REASON);
  });
});

describe('a Word file too long to convert', () => {
  const refusal = Object.assign(
    new Error('word_document_too_long: 50000000 bytes of body XML'),
    { name: 'WordDocumentTooLongError' }
  );

  it('is counted under its own code, apart from an out-of-memory crash', () => {
    expect(jobFailureReasonCode(refusal)).toBe('word_document_too_long');
  });

  it('tells the user to split the file', () => {
    expect(jobFailureReasonFromError(refusal, 'job-long')).toBe(
      CONVERSION_OUT_OF_MEMORY_REASON
    );
  });
});

describe('an HTML page too large to parse', () => {
  const refusal = Object.assign(
    new Error(
      'html_too_large_to_parse: over 960000000 bytes of estimated parse heap or 900000 elements'
    ),
    { name: 'HtmlTooLargeToParseError' }
  );

  it('is counted under its own code, apart from an out-of-memory crash', () => {
    expect(jobFailureReasonCode(refusal)).toBe('html_too_large_to_parse');
  });

  it('tells the user to split the file', () => {
    expect(jobFailureReasonFromError(refusal, 'job-large-html')).toBe(
      CONVERSION_OUT_OF_MEMORY_REASON
    );
  });
});

describe('an HTML page nested too deeply', () => {
  const refusal = Object.assign(
    new Error('html_nested_too_deeply: over 1000 levels'),
    { name: 'HtmlNestedTooDeeplyError' }
  );

  it('is counted under its own code', () => {
    expect(jobFailureReasonCode(refusal)).toBe('html_nested_too_deeply');
  });

  it('tells the user to move the nested blocks up', () => {
    expect(jobFailureReasonFromError(refusal, 'job-deep-html')).toBe(
      'This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, then upload the file again.'
    );
  });
});

describe('a mind map file 2anki cannot read, on the async path', () => {
  function thrownBy(parse: () => unknown): Error {
    try {
      parse();
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected the parser to throw');
  }

  it.each([
    ['text that is not JSON', () => parseBrainstormsJson('{not json')],
    ['a top-level list', () => parseBrainstormsJson('[]')],
    ['no nodes', () => parseBrainstormsJson('{"edges":[]}')],
    ['no connections', () => parseBrainstormsJson('{"nodes":[]}')],
    ['an OPML file with no body', () => parseOpml('<opml></opml>')],
  ])(
    'gives the parser message as the job reason and code mindmap_unreadable for %s',
    (_label, parse) => {
      const thrown = thrownBy(parse);
      const rebuilt = Object.assign(new Error(thrown.message), {
        name: thrown.name,
      });

      expect(jobFailureReasonFromError(rebuilt, 'job-mindmap')).toBe(
        thrown.message
      );
      expect(jobFailureReasonCode(rebuilt)).toBe('mindmap_unreadable');
    }
  );
});

describe('an HTML read the busy reader turned away', () => {
  it.each(['lane_busy', 'owner_queue_full'] as const)(
    'gives a job refused as %s the try-again reason, not the nesting one',
    (reason) => {
      const fromChild = rebuildTaskError(
        serializeTaskError(new ConversionQueueRefusedError(reason, 0))
      );

      expect(jobFailureReasonFromError(fromChild, 'job-busy')).toBe(
        jobFailureReasonFromError(new Error('anything else'), 'job-busy')
      );
      expect(jobFailureReasonCode(fromChild)).toBe('unknown');
    }
  );
});
