import type { IAiProviderChoiceRepository } from '../../../data_layer/AiProviderChoiceRepository';
import { getFeatureFlag } from '../../featureFlags/getFeatureFlag';
import { isOpsOwnerEmail } from '../../ops/opsOwner';
import { BUILT_CARD_MODEL_PROVIDERS } from './builtCardModelProviders';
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

export interface AiProviderAccount {
  userId: number;
  repository: Pick<IAiProviderChoiceRepository, 'getAccountEmail'>;
}

type OwnerCheck = () => Promise<boolean>;

function ownerCheckFor(account: AiProviderAccount): OwnerCheck {
  let answer: Promise<boolean> | null = null;
  return () => {
    answer ??= account.repository
      .getAccountEmail(account.userId)
      .then(isOpsOwnerEmail);
    return answer;
  };
}

async function isOfferedTo(
  id: CardModelProviderId,
  isOpsOwner: OwnerCheck
): Promise<boolean> {
  const gate = GATES.get(id);
  if (gate == null) return id === 'anthropic';
  const key = process.env[gate.keyName]?.trim() ?? '';
  if (key.length === 0) return false;
  const built = BUILT_CARD_MODEL_PROVIDERS.has(id);
  const flagOn = await getFeatureFlag(gate.flag, false);
  if (built === flagOn) return flagOn;
  return (await isOpsOwner()) ? built : flagOn;
}

export async function isAiProviderOffered(
  id: CardModelProviderId,
  account: AiProviderAccount
): Promise<boolean> {
  return isOfferedTo(id, ownerCheckFor(account));
}

export async function offeredAiProviders(
  account: AiProviderAccount
): Promise<CardModelProviderId[]> {
  const isOpsOwner = ownerCheckFor(account);
  const offered = await Promise.all(
    CARD_MODEL_PROVIDER_IDS.map(async (id) => ({
      id,
      offered: await isOfferedTo(id, isOpsOwner),
    }))
  );
  return offered.filter((entry) => entry.offered).map((entry) => entry.id);
}
