import type { IAiProviderChoiceRepository } from '../../data_layer/AiProviderChoiceRepository';
import { __setAiProviderChoiceRepositoryForTests } from '../../lib/claude/providers/aiProviderChoiceSource';

export const storedAiProviderChoices = new Map<number, string>();

export const storedAccountEmails = new Map<number, string>();

export const unconfirmedAccounts = new Set<number>();

const storedChoicesRepository: IAiProviderChoiceRepository = {
  get: (userId) => Promise.resolve(storedAiProviderChoices.get(userId) ?? null),
  set: (userId, provider) => {
    storedAiProviderChoices.set(userId, provider);
    return Promise.resolve();
  },
  getAccountEmail: (userId) =>
    Promise.resolve({
      email: storedAccountEmails.get(userId) ?? null,
      email_verified: !unconfirmedAccounts.has(userId),
    }),
};

export function readAiProviderChoicesFromMemory(): void {
  storedAiProviderChoices.clear();
  storedAccountEmails.clear();
  unconfirmedAccounts.clear();
  __setAiProviderChoiceRepositoryForTests(storedChoicesRepository);
}

export function readAiProviderChoicesFromDatabase(): void {
  storedAiProviderChoices.clear();
  storedAccountEmails.clear();
  unconfirmedAccounts.clear();
  __setAiProviderChoiceRepositoryForTests(null);
}
