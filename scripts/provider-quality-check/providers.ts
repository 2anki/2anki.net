import { AsyncLocalStorage } from 'node:async_hooks';

import type Anthropic from '@anthropic-ai/sdk';
import type { GoogleGenAI } from '@google/genai';
import type OpenAI from 'openai';

import { getAnthropicClient } from '../../src/lib/claude/ClaudeService';
import { createAnthropicCardModelProvider } from '../../src/lib/claude/providers/anthropicCardModel';
import type {
  CardModelProvider,
  CardModelProviderId,
} from '../../src/lib/claude/providers/CardModelProvider';
import {
  createGeminiCardModelProvider,
  type GeminiCardModelDeps,
} from '../../src/lib/claude/providers/geminiCardModel';
import { getGeminiClient } from '../../src/lib/claude/providers/geminiClient';
import {
  createMistralCardModelProvider,
  type MistralCardModelDeps,
} from '../../src/lib/claude/providers/mistralCardModel';
import {
  createOpenAICardModelProvider,
  type OpenAICardModelDeps,
} from '../../src/lib/claude/providers/openaiCardModel';
import { getOpenAIClient } from '../../src/lib/claude/providers/openaiClient';
import type { QualityCheckProvider, SendCount } from './meteredProvider';

export const PROVIDER_KEY_ENV = new Map<CardModelProviderId, string>([
  ['anthropic', 'ANTHROPIC_API_KEY'],
  ['openai', 'OPENAI_API_KEY'],
  ['gemini', 'GEMINI_API_KEY'],
  ['mistral', 'MISTRAL_API_KEY'],
]);

const noOpsEmail = () => Promise.resolve();

const COUNTED_RESPONSE_METHODS = new Set<PropertyKey>(['create', 'stream']);

const COUNTED_GEMINI_METHODS = new Set<PropertyKey>([
  'generateContent',
  'generateContentStream',
]);

export function createQualityCheckAnthropicProvider(
  client: Anthropic
): CardModelProvider {
  return createAnthropicCardModelProvider(
    client.withOptions({ maxRetries: 0 })
  );
}

function countingResponses(
  responses: OpenAI['responses'],
  sendCounts: AsyncLocalStorage<SendCount>
): OpenAI['responses'] {
  return new Proxy(responses, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (
        !COUNTED_RESPONSE_METHODS.has(property) ||
        typeof value !== 'function'
      ) {
        return value;
      }
      return (...args: unknown[]) => {
        const count = sendCounts.getStore();
        if (count != null) count.sends += 1;
        return Reflect.apply(value, target, args);
      };
    },
  });
}

export function createQualityCheckOpenAIProvider(
  client: OpenAI,
  deps: OpenAICardModelDeps = {}
): QualityCheckProvider {
  const sendCounts = new AsyncLocalStorage<SendCount>();
  const responses = countingResponses(client.responses, sendCounts);
  const countingClient = new Proxy(client, {
    get: (target, property, receiver) =>
      property === 'responses'
        ? responses
        : Reflect.get(target, property, receiver),
  });
  const provider = createOpenAICardModelProvider(countingClient, {
    alertOutOfCredit: noOpsEmail,
    ...deps,
  });
  return {
    ...provider,
    countSends: (count, work) => sendCounts.run(count, work),
  };
}

function countingModels(
  models: GoogleGenAI['models'],
  sendCounts: AsyncLocalStorage<SendCount>
): GoogleGenAI['models'] {
  return new Proxy(models, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (
        !COUNTED_GEMINI_METHODS.has(property) ||
        typeof value !== 'function'
      ) {
        return value;
      }
      return (...args: unknown[]) => {
        const count = sendCounts.getStore();
        if (count != null) count.sends += 1;
        return Reflect.apply(value, target, args);
      };
    },
  });
}

export function createQualityCheckGeminiProvider(
  client: GoogleGenAI,
  deps: GeminiCardModelDeps = {}
): QualityCheckProvider {
  const sendCounts = new AsyncLocalStorage<SendCount>();
  const models = countingModels(client.models, sendCounts);
  const countingClient = new Proxy(client, {
    get: (target, property, receiver) =>
      property === 'models' ? models : Reflect.get(target, property, receiver),
  });
  const provider = createGeminiCardModelProvider(countingClient, {
    alertOutOfCredit: noOpsEmail,
    ...deps,
  });
  return {
    ...provider,
    countSends: (count, work) => sendCounts.run(count, work),
  };
}

export function createQualityCheckMistralProvider(
  apiKey: string,
  deps: MistralCardModelDeps = {}
): QualityCheckProvider {
  const sendCounts = new AsyncLocalStorage<SendCount>();
  const send = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const provider = createMistralCardModelProvider(apiKey, {
    alertOutOfCredit: noOpsEmail,
    ...deps,
    fetch: (input, init) => {
      const count = sendCounts.getStore();
      if (count != null) count.sends += 1;
      return send(input, init);
    },
  });
  return {
    ...provider,
    countSends: (count, work) => sendCounts.run(count, work),
  };
}

export const QUALITY_CHECK_PROVIDERS = new Map<
  CardModelProviderId,
  () => QualityCheckProvider
>([
  [
    'anthropic',
    () => createQualityCheckAnthropicProvider(getAnthropicClient()),
  ],
  [
    'mistral',
    () => createQualityCheckMistralProvider(process.env.MISTRAL_API_KEY ?? ''),
  ],
  ['openai', () => createQualityCheckOpenAIProvider(getOpenAIClient())],
  ['gemini', () => createQualityCheckGeminiProvider(getGeminiClient())],
]);
