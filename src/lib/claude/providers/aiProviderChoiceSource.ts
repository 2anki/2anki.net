import type { IAiProviderChoiceRepository } from '../../../data_layer/AiProviderChoiceRepository';

let repositoryOverride: IAiProviderChoiceRepository | null = null;

export function aiProviderChoiceOverride(): IAiProviderChoiceRepository | null {
  return repositoryOverride;
}

export function __setAiProviderChoiceRepositoryForTests(
  repository: IAiProviderChoiceRepository | null
): void {
  repositoryOverride = repository;
}
