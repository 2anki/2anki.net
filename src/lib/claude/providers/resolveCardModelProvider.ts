import type Anthropic from '@anthropic-ai/sdk';

import { getDatabase } from '../../../data_layer';
import {
  AiProviderChoiceRepository,
  type IAiProviderChoiceRepository,
} from '../../../data_layer/AiProviderChoiceRepository';
import { aiProviderChoiceOverride } from './aiProviderChoiceSource';
import { AiProviderChangedError } from './AiProviderChangedError';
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
  reason: 'unknown' | 'not_offered' | 'not_built' | 'not_agreed'
): never {
  console.warn('[ai-provider] refused a call', { provider, reason });
  throw reason === 'not_agreed'
    ? new AiProviderChangedError()
    : new AiProviderUnavailableError();
}

const PROVIDER_WHEN_NONE_IS_STORED: CardModelProviderId = 'anthropic';

export type AiProviderSubject =
  | { anonymous: true }
  | { userId: number; agreed?: string };

export const aiProviderSubjectOf = (userId: number | null): AiProviderSubject =>
  userId == null ? { anonymous: true } : { userId };

// A file goes only to the company agreed to when it was sent. Every call for an
// upload or a restart resolves through this subject, so a switch made while the
// job waited or ran is refused. A job that names no company is from before the
// id was saved, when Anthropic was the only company a page named.
export const uploadAiSubjectOf = (
  userId: number | null,
  agreed: string | undefined
): AiProviderSubject =>
  userId == null
    ? { anonymous: true }
    : { userId, agreed: agreed ?? PROVIDER_WHEN_NONE_IS_STORED };

export async function aiProviderInForce(
  subject: AiProviderSubject
): Promise<string> {
  const stored =
    'anonymous' in subject ? null : await choices().get(subject.userId);
  return stored ?? PROVIDER_WHEN_NONE_IS_STORED;
}

export async function agreedToAnotherAiProvider(
  agreed: unknown,
  subject: AiProviderSubject
): Promise<boolean> {
  return (
    parseAiProviderId(agreed) == null ||
    agreed !== (await aiProviderInForce(subject))
  );
}

async function chosenProviderId(
  subject: AiProviderSubject
): Promise<CardModelProviderId> {
  if ('anonymous' in subject) return PROVIDER_WHEN_NONE_IS_STORED;
  const repository = choices();
  const stored = await repository.get(subject.userId);
  const inForce = stored ?? PROVIDER_WHEN_NONE_IS_STORED;
  if (subject.agreed !== undefined && subject.agreed !== inForce) {
    return refuse(inForce, 'not_agreed');
  }
  if (stored == null) return PROVIDER_WHEN_NONE_IS_STORED;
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
