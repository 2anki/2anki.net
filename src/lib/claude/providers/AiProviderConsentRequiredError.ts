import { HttpCodedError } from '../../errors/HttpCodedError';
import type { CardModelProviderId } from './CardModelProvider';
import { chatConsentCovers } from './chatConsent';

export const AI_PROVIDER_CONSENT_REQUIRED_MESSAGE =
  "You haven't agreed to send this to the AI provider on your account. No credits were used. Agree to it in Chat or Photo to Deck on 2anki.net, or pick another provider on your account page.";

export class AiProviderConsentRequiredError extends HttpCodedError {
  constructor() {
    super(AI_PROVIDER_CONSENT_REQUIRED_MESSAGE, 409, 'consent_required');
  }
}

export function assertAiProviderConsent(
  providerId: CardModelProviderId,
  consentedProvider: CardModelProviderId | null | undefined
): void {
  if (!chatConsentCovers(providerId, consentedProvider)) {
    throw new AiProviderConsentRequiredError();
  }
}
