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

const COMBINED_FORMAT =
  ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":capped-referrer" ":capped-user-agent"';

const combined = morgan.compile(COMBINED_FORMAT);

export function accessLogWithoutStripeIds(
  tokens: morgan.TokenIndexer,
  req: IncomingMessage,
  res: ServerResponse
): string | null {
  const line = combined(tokens, req, res);
  return line == null ? null : redactLogText(line);
}
