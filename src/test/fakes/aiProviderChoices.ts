import type { IAiProviderChoiceRepository } from '../../data_layer/AiProviderChoiceRepository';
import { __setAiProviderChoiceRepositoryForTests } from '../../lib/claude/providers/aiProviderChoiceSource';

export const storedAiProviderChoices = new Map<number, string>();

export const storedAccountEmails = new Map<number, string>();

const storedChoicesRepository: IAiProviderChoiceRepository = {
  get: (userId) => Promise.resolve(storedAiProviderChoices.get(userId) ?? null),
  set: (userId, provider) => {
    storedAiProviderChoices.set(userId, provider);
    return Promise.resolve();
  },
  getAccountEmail: (userId) =>
    Promise.resolve(storedAccountEmails.get(userId) ?? null),
};

export function readAiProviderChoicesFromMemory(): void {
  storedAiProviderChoices.clear();
  storedAccountEmails.clear();
  __setAiProviderChoiceRepositoryForTests(storedChoicesRepository);
}

export function readAiProviderChoicesFromDatabase(): void {
  storedAiProviderChoices.clear();
  storedAccountEmails.clear();
  __setAiProviderChoiceRepositoryForTests(null);
}
