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
import { createOpenAICardModelProvider } from './openaiCardModel';
import { getOpenAIClient } from './openaiClient';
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

async function offeredAndBuilt(
  chosen: Exclude<CardModelProviderId, 'anthropic'>
): Promise<'openai'> {
  if (!(await isAiProviderOffered(chosen)))
    return refuse(chosen, 'not_offered');
  if (chosen === 'openai') return chosen;
  return refuse(chosen, 'not_built');
}

export type AiProviderSubject = { anonymous: true } | { userId: number };

export const aiProviderSubjectOf = (userId: number | null): AiProviderSubject =>
  userId == null ? { anonymous: true } : { userId };

async function chosenProvider(
  subject: AiProviderSubject
): Promise<CardModelProviderId> {
  if ('anonymous' in subject) return 'anthropic';
  const stored = await choices().get(subject.userId);
  if (stored == null) return 'anthropic';
  const chosen = parseAiProviderId(stored);
  if (chosen == null) return refuse(stored, 'unknown');
  if (chosen === 'anthropic') return chosen;
  return offeredAndBuilt(chosen);
}

export async function assertAiProviderChoiceBuilt(
  subject: AiProviderSubject
): Promise<void> {
  await chosenProvider(subject);
}

export async function resolveCardModelProvider(
  subject: AiProviderSubject,
  anthropic: Anthropic
): Promise<CardModelProvider> {
  const chosen = await chosenProvider(subject);
  if (chosen === 'openai') {
    return createOpenAICardModelProvider(getOpenAIClient());
  }
  return createAnthropicCardModelProvider(anthropic);
}
