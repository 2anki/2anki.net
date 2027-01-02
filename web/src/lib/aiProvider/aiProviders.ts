export const AI_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'gemini',
  'mistral',
] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export interface AiProvidersSession {
  offered: string[];
  chosen: string | null;
}

const COMPANIES = new Map<AiProviderId, string>([
  ['anthropic', 'Anthropic'],
  ['openai', 'OpenAI'],
  ['gemini', 'Google'],
  ['mistral', 'Mistral AI'],
]);

const PRODUCT_NAMES = new Map<AiProviderId, string>([
  ['anthropic', 'Claude (Anthropic)'],
  ['openai', 'OpenAI'],
  ['gemini', 'Gemini (Google)'],
  ['mistral', 'Mistral'],
]);

export function parseAiProviderId(value: unknown): AiProviderId | null {
  return AI_PROVIDER_IDS.find((id) => id === value) ?? null;
}

export const SIGNED_OUT_AI_PROVIDER_COMPANY = 'Anthropic';

export function aiProviderCompany(chosen: string | null | undefined): string {
  return (
    COMPANIES.get(parseAiProviderId(chosen) ?? 'anthropic') ??
    SIGNED_OUT_AI_PROVIDER_COMPANY
  );
}

export function aiProviderProductName(id: AiProviderId): string {
  return PRODUCT_NAMES.get(id) ?? id;
}

export function offeredAiProviderIds(
  session: AiProvidersSession | null | undefined
): AiProviderId[] {
  const offered = new Set(session?.offered ?? []);
  return AI_PROVIDER_IDS.filter((id) => offered.has(id));
}

export function sameAiProvider(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  return (
    (parseAiProviderId(left) ?? 'anthropic') ===
    (parseAiProviderId(right) ?? 'anthropic')
  );
}

export function storedAiProviderIsGone(
  session: AiProvidersSession | null | undefined
): boolean {
  const stored = parseAiProviderId(session?.chosen);
  return stored != null && !offeredAiProviderIds(session).includes(stored);
}

export function aiProviderPickerShown(
  session: AiProvidersSession | null | undefined
): boolean {
  return (
    offeredAiProviderIds(session).length >= 2 || storedAiProviderIsGone(session)
  );
}

export function currentAiProviderId(
  session: AiProvidersSession | null | undefined
): AiProviderId {
  return parseAiProviderId(session?.chosen) ?? 'anthropic';
}
