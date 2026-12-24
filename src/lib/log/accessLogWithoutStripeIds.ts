import type { IncomingMessage, ServerResponse } from 'node:http';
import morgan from 'morgan';

import { redactConnectorDeckIds } from './redactConnectorDeckIds';
import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';
import { redactStripeIds } from './redactStripeIds';
import { redactUrlCredentials } from './redactUrlCredentials';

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
    : redactUrlCredentials(
        redactConnectorDeckIds(
          redactNotionConnectSecrets(redactStripeIds(line))
        )
      );
}
