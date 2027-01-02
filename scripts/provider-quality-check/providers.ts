import { getAnthropicClient } from '../../src/lib/claude/ClaudeService';
import { createAnthropicCardModelProvider } from '../../src/lib/claude/providers/anthropicCardModel';
import type {
  CardModelProvider,
  CardModelProviderId,
} from '../../src/lib/claude/providers/CardModelProvider';
import { createOpenAICardModelProvider } from '../../src/lib/claude/providers/openaiCardModel';
import { getOpenAIClient } from '../../src/lib/claude/providers/openaiClient';

export const PROVIDER_KEY_ENV = new Map<CardModelProviderId, string>([
  ['anthropic', 'ANTHROPIC_API_KEY'],
  ['openai', 'OPENAI_API_KEY'],
  ['gemini', 'GEMINI_API_KEY'],
  ['mistral', 'MISTRAL_API_KEY'],
]);

const noOpsEmail = () => Promise.resolve();

export const QUALITY_CHECK_PROVIDERS = new Map<
  CardModelProviderId,
  () => CardModelProvider
>([
  ['anthropic', () => createAnthropicCardModelProvider(getAnthropicClient())],
  [
    'openai',
    () =>
      createOpenAICardModelProvider(getOpenAIClient(), {
        alertOutOfCredit: noOpsEmail,
      }),
  ],
]);
