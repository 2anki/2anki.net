import type { IncomingMessage, ServerResponse } from 'node:http';
import morgan from 'morgan';

import { redactLogText } from './redactLogText';

export const LOGGED_HEADER_MAX_LENGTH = 2048;

function cappedHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  const text = Array.isArray(value) ? value.join(', ') : value;
  return text == null
    ? undefined
    : redactLogText(text).slice(0, LOGGED_HEADER_MAX_LENGTH);
}

morgan.token(
  'capped-referrer',
  (req: IncomingMessage) =>
    cappedHeader(req, 'referer') ?? cappedHeader(req, 'referrer')
);
morgan.token('capped-user-agent', (req: IncomingMessage) =>
  cappedHeader(req, 'user-agent')
);

// Each field a client controls is redacted on its own, before morgan's token
// wrapper escapes it: a pass over the whole line let an unterminated secret
// erase the status and user agent (CWE-117), and redacting after escaping
// could strip the backslash from an escaped quote.
function redactedField(value: string | undefined): string | undefined {
  return value == null ? undefined : redactLogText(value);
}

const BASIC_CREDENTIALS = /^ *basic +([\w.~+/-]+=*) *$/i;

function basicAuthUser(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  const encoded = header == null ? null : BASIC_CREDENTIALS.exec(header);
  if (encoded == null) {
    return undefined;
  }
  const decoded = Buffer.from(encoded[1], 'base64').toString();
  const separator = decoded.indexOf(':');
  return separator === -1 ? undefined : decoded.slice(0, separator);
}

type LoggedRequest = IncomingMessage & { originalUrl?: string; ip?: string };

morgan.token('redacted-url', (req: LoggedRequest) =>
  redactedField(req.originalUrl || req.url)
);
morgan.token('redacted-remote-user', (req: IncomingMessage) =>
  redactedField(basicAuthUser(req))
);
morgan.token('redacted-remote-addr', (req: LoggedRequest) =>
  redactedField(req.ip || req.socket?.remoteAddress)
);

const COMBINED_FORMAT =
  ':redacted-remote-addr - :redacted-remote-user [:date[clf]] ":method :redacted-url HTTP/:http-version" :status :res[content-length] ":capped-referrer" ":capped-user-agent"';

const combined = morgan.compile(COMBINED_FORMAT);

export function accessLogWithoutStripeIds(
  tokens: morgan.TokenIndexer,
  req: IncomingMessage,
  res: ServerResponse
): string | null {
  return combined(tokens, req, res) ?? null;
}
