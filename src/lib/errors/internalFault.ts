import { APIResponseError } from '@notionhq/client';

import { EmailSendError } from '../../services/EmailService/sendMail';
import { isDatabaseConnectionFault } from '../misc/isDatabaseConnectionFault';
import { isStripeAccessError } from '../misc/isStripeAccessError';
import { isClaudeApiError } from './claudeApiError';

export { isClaudeApiError } from './claudeApiError';

export const INTERNAL_FAULT_MESSAGE =
  'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.';

const SQLSTATE_RE = /^[0-9A-Z]{5}$/;

// An error that crossed the upload worker boundary is rebuilt as a plain
// Error carrying the original name, so a crash there is named TypeError
// rather than being an instance of it (#5139).
const NATIVE_FAULT_NAMES = new Set([
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
]);

/**
 * Native JS error classes and database faults are never intentional
 * user-facing messages — surfacing err.message for these leaks internals
 * (CWE-209) and mislabels a server bug as a client fault. Deliberate throws
 * (limit errors, upload-shape errors) are plain Error and keep the 400 path.
 * A failed email send (EmailSendError) is ours as well, and its message
 * carries SendGrid's reason ("from address does not match a verified Sender
 * Identity").
 */
export function isInternalFault(err: Error): boolean {
  if (
    err instanceof EmailSendError ||
    err instanceof TypeError ||
    err instanceof RangeError ||
    err instanceof ReferenceError ||
    NATIVE_FAULT_NAMES.has(err.name)
  ) {
    return true;
  }
  if (
    err.message.startsWith('Knex:') ||
    err.name === 'KnexTimeoutError' ||
    isDatabaseConnectionFault(err.message)
  ) {
    return true;
  }
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && SQLSTATE_RE.test(code)) {
    return true;
  }
  // Node's filesystem/OS errors (ENOENT, EACCES, ENOSPC, ...) always carry
  // both a string `code` and a numeric `errno` — a signal no deliberate
  // upload-shape error sets. A missing/unreadable file on our own disk is
  // our bug, not something to hand the raw path back to the client as a 400.
  return (
    typeof code === 'string' &&
    typeof (err as { errno?: unknown }).errno === 'number'
  );
}

function isAwsServiceError(err: Error): boolean {
  return '$metadata' in err || '$fault' in err;
}

function isSqliteError(err: Error): boolean {
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('SQLITE_');
}

// Errors raised by a provider SDK carry the provider's own wording: account
// ids, request ids, key prefixes and bucket paths.
export function isProviderFault(err: Error): boolean {
  return (
    isClaudeApiError(err) ||
    isAwsServiceError(err) ||
    isStripeAccessError(err) ||
    APIResponseError.isAPIResponseError(err) ||
    isSqliteError(err)
  );
}

export function clientSafeMessage(
  err: unknown,
  fallback: string = INTERNAL_FAULT_MESSAGE
): string {
  if (err instanceof Error && !isInternalFault(err) && !isProviderFault(err)) {
    return err.message;
  }
  return fallback;
}
