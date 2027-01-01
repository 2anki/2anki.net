import type Anthropic from '@anthropic-ai/sdk';

import { getDatabase } from '../../../data_layer';
import {
  AiProviderChoiceRepository,
  type IAiProviderChoiceRepository,
} from '../../../data_layer/AiProviderChoiceRepository';
import { aiProviderChoiceOverride } from './aiProviderChoiceSource';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { isAiProviderOffered, parseAiProviderId } from './aiProviderOffer';
import { createAnthropicCardModelProvider } from './anthropicCardModel';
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

async function refusalFor(chosen: CardModelProviderId): Promise<never> {
  if (await isAiProviderOffered(chosen)) return refuse(chosen, 'not_built');
  return refuse(chosen, 'not_offered');
}

export type AiProviderSubject = { anonymous: true } | { userId: number };

export const aiProviderSubjectOf = (userId: number | null): AiProviderSubject =>
  userId == null ? { anonymous: true } : { userId };

export async function assertAiProviderChoiceBuilt(
  subject: AiProviderSubject
): Promise<void> {
  if ('anonymous' in subject) return;
  const stored = await choices().get(subject.userId);
  if (stored == null) return;
  const chosen = parseAiProviderId(stored);
  if (chosen == null) return refuse(stored, 'unknown');
  if (chosen === 'anthropic') return;
  return refusalFor(chosen);
}

export async function resolveCardModelProvider(
  subject: AiProviderSubject,
  anthropic: Anthropic
): Promise<CardModelProvider> {
  await assertAiProviderChoiceBuilt(subject);
  return createAnthropicCardModelProvider(anthropic);
}
