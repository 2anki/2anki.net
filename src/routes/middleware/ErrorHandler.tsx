import express from 'express';
import fs from 'fs';
import { inspect } from 'node:util';
import multer from 'multer';
import nodemailer from 'nodemailer';
import { UploadedFile } from '../../lib/storage/types';
import { isLimitError } from '../../lib/misc/isLimitError';
import { formFieldTooLongMessage } from '../../lib/upload/fieldTooLongMessage';
import {
  exposedHttpClientStatus,
  isExpectedClientFault,
} from '../../lib/misc/isExpectedClientFault';
import { isEmptyPayload } from '../../lib/misc/isEmptyPayload';
import {
  isDatabaseConnectionFault,
  withoutQueryText,
} from '../../lib/misc/isDatabaseConnectionFault';
import { redactConnectorDeckIds } from '../../lib/log/redactConnectorDeckIds';
import { redactStripeIds } from '../../lib/log/redactStripeIds';
import { redactUrlCredentials } from '../../lib/log/redactUrlCredentials';
import { isStripeAccessError } from '../../lib/misc/isStripeAccessError';
import { preserveFilesForDebugging } from '../../lib/debug/preserveFilesForDebugging';
import { redactRequestBody } from '../../lib/debug/redactRequestBody';
import { shouldShareFilesForDebugging } from './shouldShareFilesForDebugging';
import * as cheerio from 'cheerio';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { EmailSendError } from '../../services/EmailService/sendMail';
import {
  PythonExitError,
  toUploadErrorCode,
} from '../../lib/anki/buildPythonExitError';
import { toNotionUploadError } from '../../lib/notion/toNotionUploadError';
import { isConversionTimedOutError } from '../../lib/workerTermination';
import { jobFailureReasonFromError } from '../../usecases/jobs/jobFailureReason';
import { zipErrorCode } from '../../lib/zip/damagedZipMessage';
import type {
  UploadErrorBody,
  UploadErrorCode,
} from '../../types/UploadErrorBody';

const transporter = nodemailer.createTransport({
  sendmail: true,
  newline: 'unix',
  path: '/usr/sbin/sendmail',
});

function buildFileSnippets(uploadedFiles: UploadedFile[]): string {
  if (!uploadedFiles || uploadedFiles.length === 0) return '';
  const lines: string[] = ['\n--- Uploaded Files ---'];
  for (const file of uploadedFiles) {
    lines.push(
      `\nFile: ${file.originalname} (${file.mimetype}, ${file.size} bytes)`
    );
    try {
      const snippet = fs.readFileSync(file.path).slice(0, 500).toString('utf8');
      lines.push(`Snippet:\n${snippet}`);
    } catch {
      lines.push('(could not read file)');
    }
  }
  return lines.join('\n');
}

function buildAttachments(uploadedFiles: UploadedFile[]) {
  if (!uploadedFiles || uploadedFiles.length === 0) return [];
  return uploadedFiles.map((file) => ({
    filename: file.originalname,
    path: file.path,
  }));
}

async function sendErrorEmail(error: Error, req: express.Request) {
  if (process.env.NODE_ENV !== 'production') return;
  if (!shouldShareFilesForDebugging(req.body)) return;

  const loggable = withoutQueryText(error);
  const $ = cheerio.load(loggable.message);
  const plainTextMessage = $.root().text();
  const subject = `[ERROR] [2anki.net] - ${plainTextMessage}`;
  const uploadedFiles = req.files as UploadedFile[];

  const message = {
    from: process.env.ERROR_SENDER_EMAIL ?? 'noreply@zoe.2anki.net',
    to: process.env.ERROR_RECEIVER_EMAIL ?? 'alexander@alemayhu.com',
    subject,
    text: `
${loggable.stack}

Request path: ${req.path == null ? req.path : redactConnectorDeckIds(req.path)}
Method: ${req.method}
Query: ${JSON.stringify(redactRequestBody(req.query))}
Body: ${JSON.stringify(redactRequestBody(req.body))}
${buildFileSnippets(uploadedFiles)}`,
    attachments: buildAttachments(uploadedFiles),
  };

  try {
    await transporter.sendMail(message);
  } catch (emailErr) {
    console.error('Failed to send error email:', emailErr);
  }
}

// A failed email send or a database socket reset is always ours, even when
// its code (ECONNRESET) looks like a client abort.
function isQuietError(err: Error): boolean {
  return (
    !(err instanceof EmailSendError) &&
    !isDatabaseConnectionFault(err.message) &&
    (isLimitError(err) || isExpectedClientFault(err))
  );
}

// When the uploader opted in to share files for debugging, keeps their upload
// and emails the error. A handler that answers with its own coded body and
// logs the error itself still calls this so the report is not lost.
export async function shareErrorForDebugging(
  req: express.Request,
  err: Error
): Promise<void> {
  const loggable = withoutQueryText(err);
  const uploadedFiles = req.files as UploadedFile[];
  const canShareFiles = shouldShareFilesForDebugging(req.body);
  if (canShareFiles && !isEmptyPayload(uploadedFiles)) {
    preserveFilesForDebugging(req, uploadedFiles, loggable);
  }

  try {
    await sendErrorEmail(loggable, req);
  } catch (emailErr) {
    console.error('Failed to send error email:', emailErr);
  }
}

export default async function ErrorHandler(
  res: express.Response,
  req: express.Request,
  err: Error
) {
  const quietError = isQuietError(err);

  if (!quietError) {
    console.info('Send error');
    console.error(
      redactUrlCredentials(
        redactConnectorDeckIds(redactStripeIds(inspect(withoutQueryText(err))))
      )
    );
    await shareErrorForDebugging(req, err);
  } else if (isLimitError(err)) {
    console.info('User no limit reached');
  }

  sendErrorResponse(res, err);
}

function uploadErrorCodeFor(err: Error): UploadErrorCode {
  if (err instanceof PythonExitError) return toUploadErrorCode(err.kind);
  // Matched by name: the upload worker rebuilds errors as plain ones.
  if (err.name === 'ClaudeRefusalError') return 'claude_refusal';
  return zipErrorCode(err) ?? 'unknown';
}

export function sendErrorResponse(res: express.Response, err: Error): void {
  const quietError = isQuietError(err);

  if (res.headersSent) {
    console.info('Skipping error response: headers already sent');
    return;
  }

  if (err instanceof HttpCodedError) {
    res.status(err.status).json({ code: err.code, message: err.message });
    return;
  }

  // Its own message is the pool's log wording, not something to show a visitor.
  if (isConversionTimedOutError(err)) {
    const body: UploadErrorBody = {
      code: 'worker_timeout',
      message: jobFailureReasonFromError(err),
    };
    res.status(400).json(body);
    return;
  }

  const exposedStatus = exposedHttpClientStatus(err);
  if (exposedStatus != null) {
    const body: UploadErrorBody = { code: 'unknown', message: err.message };
    res.status(exposedStatus).json(body);
    return;
  }

  if (err instanceof multer.MulterError) {
    const multerBody = toMulterErrorBody(err);
    res
      .status(multerBody.status)
      .json({ code: multerBody.code, message: multerBody.message });
    return;
  }

  const notionError = toNotionUploadError(err);
  if (notionError) {
    res.status(notionError.status).json(notionError.body);
    return;
  }

  if (!quietError && (isInternalFault(err) || isStripeAccessError(err))) {
    const body: UploadErrorBody = {
      code: 'unknown',
      message:
        'Something broke on our end. Try again — if it keeps failing, email support@2anki.net.',
    };
    res.status(500).json(body);
    return;
  }

  // A deck-builder crash with no known cause is our fault, not the request's.
  if (err instanceof PythonExitError && err.kind === 'unknown') {
    const body: UploadErrorBody = {
      code: 'deck_builder_crash',
      message: err.message,
    };
    res.status(500).json(body);
    return;
  }
  const code: UploadErrorCode = uploadErrorCodeFor(err);
  const body: UploadErrorBody = { code, message: err.message };
  res.status(400).json(body);
}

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
 * A rejected Stripe key (isStripeAccessError) is our configuration fault too;
 * its message names the key prefix and the missing permission. A failed email
 * send (EmailSendError) is ours as well, and its message carries SendGrid's
 * reason ("from address does not match a verified Sender Identity").
 */
function isInternalFault(err: Error): boolean {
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

function toMulterErrorBody(err: multer.MulterError): {
  status: number;
  code: UploadErrorCode;
  message: string;
} {
  if (err.code === 'LIMIT_FILE_SIZE') {
    return {
      status: 413,
      code: 'too_large',
      message:
        'Upload failed — file is over the 100 MB limit. Try splitting it.',
    };
  }
  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    return {
      status: 415,
      code: 'unsupported_format',
      message:
        "This file type isn't supported. Use .zip, .html, .md, .csv, or .apkg.",
    };
  }
  // Not too_large: that code renders file-size copy, and this is a text field.
  if (err.code === 'LIMIT_FIELD_VALUE') {
    return {
      status: 413,
      code: 'unknown',
      message: formFieldTooLongMessage(err.field),
    };
  }
  return { status: 400, code: 'unknown', message: err.message };
}
