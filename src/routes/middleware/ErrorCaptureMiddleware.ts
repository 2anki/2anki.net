import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';
import { FallbackErrorPayload } from '../../lib/errorFallback';
import { resolveClientIp } from '../../lib/rateLimit/ipHelpers';
import { buildUnknownPythonErrorContext } from '../../lib/anki/scrubPythonRawOutput';
import { isLimitError } from '../../lib/misc/isLimitError';
import { isExpectedClientFault } from '../../lib/misc/isExpectedClientFault';
import {
  isDatabaseConnectionFault,
  withoutQueryText,
} from '../../lib/misc/isDatabaseConnectionFault';
import { EmailSendError } from '../../services/EmailService/sendMail';
import { isStripeAccessError } from '../../lib/misc/isStripeAccessError';
import { redactConnectorDeckIds } from '../../lib/log/redactConnectorDeckIds';
import { redactNotionConnectSecrets } from '../../lib/log/redactNotionConnectSecrets';
import { redactStripeIds } from '../../lib/log/redactStripeIds';
import { redactUrlCredentials } from '../../lib/log/redactUrlCredentials';
import {
  makeStripeAccessErrorReporter,
  StripeAccessErrorReporter,
} from '../../services/StripeAccessErrorReporter';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

type FallbackWriter = (payload: FallbackErrorPayload) => void;

/**
 * body-parser tags a request with an unparseable JSON body as
 * `entity.parse.failed`. These are overwhelmingly scanner probes POSTing
 * garbage to exploit paths (/_bulk, /jeecg-boot/..., telemetry endpoints) —
 * a client fault, not a server error. Recording them buries real crashes in
 * the error dashboard. ErrorHandler still returns 400 to the caller.
 */
const isMalformedRequestBody = (err: Error): boolean =>
  (err as { type?: string })?.type === 'entity.parse.failed';

export type ServerErrorRecorder = (
  err: Error,
  req: Request,
  res: Response
) => Promise<void>;

/**
 * Writes one error_events row (source 'server') for an unexpected error,
 * deduplicated per message + client IP over five minutes, falling back to the
 * JSONL file when the database is unreachable. Never throws. Exported so a
 * controller that answers its own 500 (instead of calling next(err)) can still
 * put the failure on the ops error dashboard.
 */
export const makeServerErrorRecorder = (
  repository: IErrorEventRepository,
  writeFallback?: FallbackWriter,
  release: string | null = null
): ServerErrorRecorder => {
  return async (err: Error, req: Request, res: Response): Promise<void> => {
    const loggable = err instanceof Error ? withoutQueryText(err) : err;
    const message = redactUrlCredentials(
      redactConnectorDeckIds(redactStripeIds(loggable?.message ?? String(err)))
    );
    const stack =
      loggable?.stack == null
        ? null
        : redactUrlCredentials(
            redactConnectorDeckIds(redactStripeIds(loggable.stack))
          );
    try {
      const messageHash = sha256(message);
      const ipHash = sha256(resolveClientIp(req));

      const isDuplicate = await repository.existsWithinWindow(
        messageHash,
        ipHash,
        5 * 60_000
      );

      if (!isDuplicate) {
        const userId =
          typeof res.locals.owner === 'number' ? res.locals.owner : null;
        const row: ErrorEventInsert = {
          source: 'server',
          message_hash: messageHash,
          message,
          stack,
          url:
            req.originalUrl == null
              ? null
              : redactUrlCredentials(
                  redactConnectorDeckIds(
                    redactNotionConnectSecrets(redactStripeIds(req.originalUrl))
                  )
                ),
          release,
          ip_hash: ipHash,
          user_id: userId,
          context: buildUnknownPythonErrorContext(err),
        };
        await repository.insert(row);
      }
    } catch {
      if (writeFallback != null) {
        writeFallback({
          source: 'server',
          message,
          stack: stack ?? undefined,
          capturedAt: new Date().toISOString(),
          phase: 'db-outage',
        });
      }
    }
  };
};

export const makeErrorCaptureMiddleware = (
  repository: IErrorEventRepository,
  writeFallback?: FallbackWriter,
  release: string | null = null,
  reportStripeAccessError?: StripeAccessErrorReporter
) => {
  const record = makeServerErrorRecorder(repository, writeFallback, release);
  const reportStripe =
    reportStripeAccessError ??
    makeStripeAccessErrorReporter(repository, release);
  return async (
    err: Error,
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    // A failed email send or a database socket reset is ours even when its
    // code (ECONNRESET) reads as a client abort, matching ErrorHandler.
    const skipped =
      !(err instanceof EmailSendError) &&
      !isDatabaseConnectionFault(err.message) &&
      (isLimitError(err) || isExpectedClientFault(err));
    if (isMalformedRequestBody(err) || skipped) {
      next(err);
      return;
    }
    if (isStripeAccessError(err)) {
      await reportStripe(err, req, res);
      next(err);
      return;
    }
    await record(err, req, res);
    next(err);
  };
};
