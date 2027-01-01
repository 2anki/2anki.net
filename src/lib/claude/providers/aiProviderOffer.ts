import { getFeatureFlag } from '../../featureFlags/getFeatureFlag';
import {
  CARD_MODEL_PROVIDER_IDS,
  type CardModelProviderId,
} from './CardModelProvider';

interface ProviderGate {
  flag: string;
  keyName: string;
}

const GATES = new Map<CardModelProviderId, ProviderGate>([
  ['openai', { flag: 'ai_provider_openai', keyName: 'OPENAI_API_KEY' }],
  ['gemini', { flag: 'ai_provider_gemini', keyName: 'GEMINI_API_KEY' }],
  ['mistral', { flag: 'ai_provider_mistral', keyName: 'MISTRAL_API_KEY' }],
]);

export function parseAiProviderId(value: unknown): CardModelProviderId | null {
  return CARD_MODEL_PROVIDER_IDS.find((id) => id === value) ?? null;
}

export async function isAiProviderOffered(
  id: CardModelProviderId
): Promise<boolean> {
  const gate = GATES.get(id);
  if (gate == null) return id === 'anthropic';
  const key = process.env[gate.keyName]?.trim() ?? '';
  if (key.length === 0) return false;
  return getFeatureFlag(gate.flag, false);
}

export async function offeredAiProviders(): Promise<CardModelProviderId[]> {
  const offered = await Promise.all(
    CARD_MODEL_PROVIDER_IDS.map(async (id) => ({
      id,
      offered: await isAiProviderOffered(id),
    }))
  );
  return offered.filter((entry) => entry.offered).map((entry) => entry.id);
}
