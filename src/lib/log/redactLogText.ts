import { redactConnectorDeckIds } from './redactConnectorDeckIds';
import { redactEmails } from './redactEmails';
import { redactJsonSecretFields } from './redactJsonSecretFields';
import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';
import { redactStripeIds } from './redactStripeIds';
import { redactUrlCredentials } from './redactUrlCredentials';

// Every redactor a logged URL, error message or stack needs, in one place, so
// a new call site cannot drop one of them (CWE-532).
export function redactLogText(text: string): string {
  return redactEmails(
    redactJsonSecretFields(
      redactUrlCredentials(
        redactConnectorDeckIds(
          redactNotionConnectSecrets(redactStripeIds(text))
        )
      )
    )
  );
}
