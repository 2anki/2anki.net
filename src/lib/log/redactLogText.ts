import { redactConnectorDeckIds } from './redactConnectorDeckIds';
import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';
import { redactStripeIds } from './redactStripeIds';
import { redactUrlCredentials } from './redactUrlCredentials';

// Every redactor a logged URL, error message or stack needs, in one place, so
// a new call site cannot drop one of them (CWE-532).
export function redactLogText(text: string): string {
  return redactUrlCredentials(
    redactConnectorDeckIds(redactNotionConnectSecrets(redactStripeIds(text)))
  );
}
