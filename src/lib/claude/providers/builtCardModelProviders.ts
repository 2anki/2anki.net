import type Anthropic from '@anthropic-ai/sdk';

import { createAnthropicCardModelProvider } from './anthropicCardModel';
import type {
  CardModelProvider,
  CardModelProviderId,
} from './CardModelProvider';
import { createGeminiCardModelProvider } from './geminiCardModel';
import { getGeminiClient } from './geminiClient';
import { createOpenAICardModelProvider } from './openaiCardModel';
import { getOpenAIClient } from './openaiClient';
import { createMistralCardModelProvider } from './mistralCardModel';

export type CardModelProviderBuilder = (
  anthropic: Anthropic
) => CardModelProvider;

export const BUILT_CARD_MODEL_PROVIDERS = new Map<
  CardModelProviderId,
  CardModelProviderBuilder
>([
  ['anthropic', createAnthropicCardModelProvider],
  [
    'mistral',
    () => createMistralCardModelProvider(process.env.MISTRAL_API_KEY ?? ''),
  ],
  ['openai', () => createOpenAICardModelProvider(getOpenAIClient())],
  ['gemini', () => createGeminiCardModelProvider(getGeminiClient())],
]);
