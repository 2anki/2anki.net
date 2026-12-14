import type { IncomingMessage, ServerResponse } from 'node:http';
import morgan from 'morgan';

import { redactConnectorDeckIds } from './redactConnectorDeckIds';
import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';
import { redactStripeIds } from './redactStripeIds';

const COMBINED_FORMAT =
  ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent"';

const combined = morgan.compile(COMBINED_FORMAT);

export function accessLogWithoutStripeIds(
  tokens: morgan.TokenIndexer,
  req: IncomingMessage,
  res: ServerResponse
): string | null {
  const line = combined(tokens, req, res);
  return line == null
    ? null
    : redactConnectorDeckIds(redactNotionConnectSecrets(redactStripeIds(line)));
}
