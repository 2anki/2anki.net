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

interface ChosenProviderConsentLocals {
  chat_consent_at?: unknown;
  ai_provider?: unknown;
}

export function sendsToUnconsentedProvider(
  locals: ChosenProviderConsentLocals
): boolean {
  if (locals.chat_consent_at != null) return false;
  return (parseAiProviderId(locals.ai_provider) ?? 'anthropic') !== 'anthropic';
}
