import type Anthropic from '@anthropic-ai/sdk';

import { getDatabase } from '../../../data_layer';
import {
  AiProviderChoiceRepository,
  type IAiProviderChoiceRepository,
} from '../../../data_layer/AiProviderChoiceRepository';
import { aiProviderChoiceOverride } from './aiProviderChoiceSource';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { isAiProviderOffered, parseAiProviderId } from './aiProviderOffer';
import {
  BUILT_CARD_MODEL_PROVIDERS,
  type CardModelProviderBuilder,
} from './builtCardModelProviders';
import type {
  CardModelProvider,
  CardModelProviderId,
} from './CardModelProvider';

const choices = (): IAiProviderChoiceRepository =>
  aiProviderChoiceOverride() ?? new AiProviderChoiceRepository(getDatabase());

function refuse(
  provider: string,
  reason: 'unknown' | 'not_offered' | 'not_built'
): never {
  console.warn('[ai-provider] refused a call', { provider, reason });
  throw new AiProviderUnavailableError();
}

export type AiProviderSubject = { anonymous: true } | { userId: number };

export const aiProviderSubjectOf = (userId: number | null): AiProviderSubject =>
  userId == null ? { anonymous: true } : { userId };

async function chosenProviderId(
  subject: AiProviderSubject
): Promise<CardModelProviderId> {
  if ('anonymous' in subject) return 'anthropic';
  const repository = choices();
  const stored = await repository.get(subject.userId);
  if (stored == null) return 'anthropic';
  const chosen = parseAiProviderId(stored);
  if (chosen == null) return refuse(stored, 'unknown');
  const account = { userId: subject.userId, repository };
  if (await isAiProviderOffered(chosen, account)) return chosen;
  return refuse(chosen, 'not_offered');
}

async function chosenProviderBuilder(
  subject: AiProviderSubject
): Promise<CardModelProviderBuilder> {
  const chosen = await chosenProviderId(subject);
  return BUILT_CARD_MODEL_PROVIDERS.get(chosen) ?? refuse(chosen, 'not_built');
}

export async function assertAiProviderChoiceBuilt(
  subject: AiProviderSubject
): Promise<void> {
  await chosenProviderBuilder(subject);
}

export async function resolveCardModelProvider(
  subject: AiProviderSubject,
  anthropic: Anthropic
): Promise<CardModelProvider> {
  const build = await chosenProviderBuilder(subject);
  return build(anthropic);
}
