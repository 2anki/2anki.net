import type { IAiProviderChoiceRepository } from '../../data_layer/AiProviderChoiceRepository';
import { __setAiProviderChoiceRepositoryForTests } from '../../lib/claude/providers/aiProviderChoiceSource';

export const storedAiProviderChoices = new Map<number, string>();

const storedChoicesRepository: IAiProviderChoiceRepository = {
  get: (userId) => Promise.resolve(storedAiProviderChoices.get(userId) ?? null),
  set: (userId, provider) => {
    storedAiProviderChoices.set(userId, provider);
    return Promise.resolve();
  },
};

export function readAiProviderChoicesFromMemory(): void {
  storedAiProviderChoices.clear();
  __setAiProviderChoiceRepositoryForTests(storedChoicesRepository);
}

export function readAiProviderChoicesFromDatabase(): void {
  storedAiProviderChoices.clear();
  __setAiProviderChoiceRepositoryForTests(null);
}
