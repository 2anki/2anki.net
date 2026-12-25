import sgMail from '@sendgrid/mail';
import { normalizeEmail } from '../../lib/email/isValidEmailShape';

// On a transport failure SendGrid rejects with the raw axios error, whose
// request config holds the API key (Authorization header) and the recipient
// (body). Callers log what they catch, so only the code and message get out.
export class EmailSendError extends Error {
  constructor(
    message: string,
    readonly code?: string | number
  ) {
    super(message);
    this.name = 'EmailSendError';
  }
}

interface SendGridFailure {
  code?: unknown;
  response?: { body?: { errors?: { message?: unknown }[] } };
}

// A 4xx carries SendGrid's own reason ("from address does not match a
// verified Sender Identity") in the response body. It holds neither the key
// nor the request, and without it a rejection logs only "Forbidden".
function sendGridReasons(error: SendGridFailure): string[] {
  const errors = error.response?.body?.errors;
  if (!Array.isArray(errors)) {
    return [];
  }
  return errors
    .map((entry) => entry?.message)
    .filter((message): message is string => typeof message === 'string');
}

export function toEmailSendError(error: unknown): EmailSendError {
  const failure = (error ?? {}) as SendGridFailure;
  const message = error instanceof Error ? error.message : '';
  const base = message === '' ? 'email send failed' : message;
  const reasons = sendGridReasons(failure);
  const code = failure.code;
  return new EmailSendError(
    reasons.length > 0 ? `${base}: ${reasons.join('; ')}` : base,
    typeof code === 'string' || typeof code === 'number' ? code : undefined
  );
}

// SendGrid answers 202 when it accepts a message and a 4xx when it refuses
// one, so a 4xx is a send that certainly did not happen. A 5xx, a timeout or a
// dropped connection says nothing about whether the message went out.
export function providerRefusedBeforeAccepting(error: unknown): boolean {
  return (
    error instanceof EmailSendError &&
    typeof error.code === 'number' &&
    error.code >= 400 &&
    error.code < 500
  );
}

type SendGridMessage = Exclude<Parameters<typeof sgMail.send>[0], unknown[]>;

const HEADER_LINE_BREAKS = /[\p{Cc}\u2028\u2029]+/gu;

function singleLineSubject(subject: SendGridMessage['subject']) {
  return typeof subject === 'string'
    ? subject.replace(HEADER_LINE_BREAKS, () => ' ')
    : subject;
}

function singleReplyTo(replyTo: unknown): string | null {
  if (typeof replyTo !== 'string') {
    return null;
  }
  return normalizeEmail(replyTo) == null ? null : replyTo.trim();
}

function withSafeHeaderValues(msg: SendGridMessage): SendGridMessage {
  const { replyTo, ...rest } = msg;
  const safe = { ...rest, subject: singleLineSubject(msg.subject) };
  if (replyTo == null) {
    return safe;
  }
  const address = singleReplyTo(replyTo);
  if (address == null) {
    console.warn('email.send.reply_to_dropped', {
      categories: msg.categories,
    });
    return safe;
  }
  return { ...safe, replyTo: address };
}

export async function sendMail(
  msg: Parameters<typeof sgMail.send>[0]
): ReturnType<typeof sgMail.send> {
  try {
    return await sgMail.send(
      Array.isArray(msg)
        ? msg.map(withSafeHeaderValues)
        : withSafeHeaderValues(msg)
    );
  } catch (error) {
    throw toEmailSendError(error);
  }
}
