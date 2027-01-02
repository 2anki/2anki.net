import type Users from '../../../data_layer/public/Users';
import type { CardModelProviderId } from './CardModelProvider';
import { parseAiProviderId } from './aiProviderOffer';

type ChatConsentFields = Partial<
  Pick<Users, 'chat_consent_at' | 'chat_consent_provider' | 'ai_provider'>
>;

export function chatConsentProvider(
  user: ChatConsentFields
): CardModelProviderId | null {
  if (user.chat_consent_at == null) {
    return null;
  }
  return parseAiProviderId(user.chat_consent_provider) ?? 'anthropic';
}

export function chatConsentForChosenProvider(
  user: ChatConsentFields
): Date | null {
  const chosen = parseAiProviderId(user.ai_provider) ?? 'anthropic';
  if (chatConsentProvider(user) === chosen) {
    return user.chat_consent_at ?? null;
  }
  return null;
}

export class ChatConsentRequiredError extends Error {
  constructor() {
    super('consent_required');
  }
}

// The consent and the company are read together when the request arrives. The
// call resolves the company again, so a switch in between is caught by naming
// the company the consent was for.
export function consentedChatProviderOf(
  locals: Record<string, unknown>
): CardModelProviderId | null {
  if (locals.chat_consent_at == null) return null;
  return parseAiProviderId(locals.ai_provider) ?? 'anthropic';
}

export function chatConsentCovers(
  providerId: CardModelProviderId,
  consentedProvider: CardModelProviderId | null | undefined
): boolean {
  return providerId === (consentedProvider ?? 'anthropic');
}

export function assertChatConsentCovers(
  providerId: CardModelProviderId,
  consentedProvider: CardModelProviderId | null | undefined
): void {
  if (!chatConsentCovers(providerId, consentedProvider)) {
    throw new ChatConsentRequiredError();
  }
}
