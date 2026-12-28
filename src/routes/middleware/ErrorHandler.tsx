import express from 'express';
import { APIResponseError } from '@notionhq/client';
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
import {
  INTERNAL_FAULT_MESSAGE,
  isInternalFault,
  isProviderFault,
} from '../../lib/errors/internalFault';
import { redactLogText } from '../../lib/log/redactLogText';
import { isStripeAccessError } from '../../lib/misc/isStripeAccessError';
import { preserveFilesForDebugging } from '../../lib/debug/preserveFilesForDebugging';
import {
  redactEmailRequestBody,
  redactRequestQuery,
} from '../../lib/debug/redactRequestBody';
import {
  errorEmailSignature,
  errorEmailThrottle,
} from '../../lib/debug/errorEmailThrottle';
import { shouldShareFilesForDebugging } from './shouldShareFilesForDebugging';
import * as cheerio from 'cheerio';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import { EmailSendError } from '../../services/EmailService/sendMail';
import {
  PythonExitError,
  toUploadErrorCode,
} from '../../lib/anki/buildPythonExitError';
import {
  toNotionUploadError,
  UNMAPPED_NOTION_ERROR_MESSAGE,
} from '../../lib/notion/toNotionUploadError';
import { isConversionTimedOutError } from '../../lib/workerTermination';
import {
  isHtmlFitToParse,
  isHtmlNestedTooDeeplyError,
  isHtmlTooLargeToParseError,
} from '../../lib/parser/htmlTooLargeToParse';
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

function plainTextOf(message: string): string {
  return isHtmlFitToParse(message)
    ? cheerio.load(message).root().text()
    : message;
}

async function sendErrorEmail(error: Error, req: express.Request) {
  if (process.env.NODE_ENV !== 'production') return;
  if (!shouldShareFilesForDebugging(req.body)) return;

  const loggable = withoutQueryText(error);
  const plainTextMessage = redactLogText(plainTextOf(loggable.message));
  const verdict = errorEmailThrottle.check(
    errorEmailSignature(loggable.name, plainTextMessage)
  );
  if (verdict !== 'send') {
    console.info(`Error email throttled: ${verdict}`);
    return;
  }
  const subject = `[ERROR] [2anki.net] - ${plainTextMessage}`;
  const uploadedFiles = req.files as UploadedFile[];
  const stack =
    loggable.stack == null ? loggable.stack : redactLogText(loggable.stack);
  const requestPath = req.path == null ? req.path : redactLogText(req.path);

  const message = {
    from: process.env.ERROR_SENDER_EMAIL ?? 'noreply@zoe.2anki.net',
    to: process.env.ERROR_RECEIVER_EMAIL ?? 'alexander@alemayhu.com',
    subject,
    text: `
${stack}

Request path: ${requestPath}
Method: ${req.method}
Query: ${redactRequestQuery(req.query)}
Body: ${redactEmailRequestBody(req.body)}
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
    console.error(redactLogText(inspect(withoutQueryText(err))));
    await shareErrorForDebugging(req, err);
  } else if (isLimitError(err)) {
    console.info('User no limit reached');
  }

  sendErrorResponse(res, err);
}

// Matched by name inside the predicates: the upload worker rebuilds errors.
function conversionRefusalCode(err: Error): UploadErrorCode | null {
  if (isConversionTimedOutError(err)) return 'worker_timeout';
  if (isHtmlNestedTooDeeplyError(err)) return 'nested_too_deeply';
  if (isHtmlTooLargeToParseError(err)) return 'too_large';
  return null;
}

function uploadErrorCodeFor(err: Error): UploadErrorCode {
  if (err instanceof PythonExitError) return toUploadErrorCode(err.kind);
  // Matched by name: the upload worker rebuilds errors as plain ones.
  if (err.name === 'ClaudeRefusalError') return 'claude_refusal';
  if (err.name === 'NotAPowerPointFileError') return 'not_a_powerpoint';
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

  // Their own messages are log wording, not something to show a visitor.
  const refusalCode = conversionRefusalCode(err);
  if (refusalCode != null) {
    const body: UploadErrorBody = {
      code: refusalCode,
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
      message: INTERNAL_FAULT_MESSAGE,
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
  const body: UploadErrorBody = { code, message: badRequestMessage(err) };
  res.status(400).json(body);
}

function badRequestMessage(err: Error): string {
  if (APIResponseError.isAPIResponseError(err)) {
    return UNMAPPED_NOTION_ERROR_MESSAGE;
  }
  return isProviderFault(err) ? INTERNAL_FAULT_MESSAGE : err.message;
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
