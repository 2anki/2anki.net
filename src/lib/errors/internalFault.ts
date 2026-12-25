import { AnthropicError } from '@anthropic-ai/sdk/core/error';

import { EmailSendError } from '../../services/EmailService/sendMail';
import { isDatabaseConnectionFault } from '../misc/isDatabaseConnectionFault';

export const INTERNAL_FAULT_MESSAGE =
  'Something broke on our end. Try again — if it keeps failing, email support@2anki.net.';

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

// The Claude SDK builds its message from the raw response body, which names
// the organization, the request id and the rate-limit tier.
export function isClaudeApiError(err: unknown): boolean {
  return err instanceof AnthropicError;
}

export function clientSafeMessage(
  err: unknown,
  fallback: string = INTERNAL_FAULT_MESSAGE
): string {
  if (err instanceof Error && !isInternalFault(err) && !isClaudeApiError(err)) {
    return err.message;
  }
  return fallback;
}
