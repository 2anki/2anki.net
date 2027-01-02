import { getDefaultEmailService } from '../../../services/EmailService/EmailService';
import { SUPPORT_CC_ADDRESS } from '../../constants';
import type { CardModelProviderId } from './CardModelProvider';

const ALERT_WINDOW_MS = 3 * 60 * 60_000;

export type ProviderOutOfCreditAlert = (
  provider: CardModelProviderId
) => Promise<void>;

export interface ProviderOutOfCreditAlertDeps {
  sendAlert?: (subject: string, body: string) => Promise<void>;
  now?: () => number;
  windowMs?: number;
}

function sendOpsAlert(subject: string, body: string): Promise<void> {
  return getDefaultEmailService().sendOpsAlertEmail(
    'ai-provider-out-of-credit',
    SUPPORT_CC_ADDRESS,
    subject,
    body
  );
}

export function createProviderOutOfCreditAlert(
  deps: ProviderOutOfCreditAlertDeps = {}
): { alert: ProviderOutOfCreditAlert; reset: () => void } {
  const sendAlert = deps.sendAlert ?? sendOpsAlert;
  const now = deps.now ?? Date.now;
  const windowMs = deps.windowMs ?? ALERT_WINDOW_MS;
  const lastAlertAt = new Map<CardModelProviderId, number>();

  const alert: ProviderOutOfCreditAlert = async (provider) => {
    const at = now();
    const last = lastAlertAt.get(provider);
    if (last != null && at - last < windowMs) return;
    lastAlertAt.set(provider, at);
    try {
      await sendAlert(
        `[2anki] ${provider} is out of API credit`,
        `A ${provider} API call was refused because the account is out of ` +
          `credit or at its spending cap. Everyone who picked ${provider} ` +
          `gets "provider unavailable" and is charged nothing until it is ` +
          `topped up or the cap is raised in the ${provider} dashboard. ` +
          `Repeats within the next ${Math.round(windowMs / 3_600_000)} hours ` +
          `are suppressed.`
      );
    } catch (error) {
      console.error('[ai-provider] out-of-credit alert failed', {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return { alert, reset: () => lastAlertAt.clear() };
}

const shared = createProviderOutOfCreditAlert();

export const alertProviderOutOfCredit: ProviderOutOfCreditAlert = (provider) =>
  shared.alert(provider);

export function __resetProviderOutOfCreditAlertsForTests(): void {
  shared.reset();
}
