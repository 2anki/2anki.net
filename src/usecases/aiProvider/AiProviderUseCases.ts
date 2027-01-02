import type { Knex } from 'knex';

import {
  AiProviderChoiceRepository,
  type IAiProviderChoiceRepository,
} from '../../data_layer/AiProviderChoiceRepository';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';
import {
  isAiProviderOffered,
  offeredAiProviders,
  parseAiProviderId,
} from '../../lib/claude/providers/aiProviderOffer';
import { AI_CHOICE_AT_KEY } from '../../lib/upload/claudeCardsDefault';
import type { CardModelProviderId } from '../../lib/claude/providers/CardModelProvider';

export interface AiProviderChoice {
  offered: CardModelProviderId[];
  chosen: CardModelProviderId | null;
}

export class AiProviderNotOfferedError extends HttpCodedError {
  constructor() {
    super(
      "That AI provider isn't available. Pick one of the providers listed.",
      400,
      'ai_provider_not_offered'
    );
  }
}

export class GetAiProviderChoiceUseCase {
  constructor(private readonly repository: IAiProviderChoiceRepository) {}

  async execute(userId: number): Promise<AiProviderChoice> {
    const [offered, stored] = await Promise.all([
      offeredAiProviders({ userId, repository: this.repository }),
      this.repository.get(userId),
    ]);
    return { offered, chosen: parseAiProviderId(stored) };
  }
}

// Turning upload AI on was consent to send files to the provider of that day.
const uploadAiTurnedOff = (): Record<string, string> => ({
  'claude-ai-flashcards': 'false',
  'image-quiz-html-to-anki': 'false',
  [AI_CHOICE_AT_KEY]: String(Math.floor(Date.now() / 1000)),
});

export class SetAiProviderUseCase {
  constructor(private readonly repository: IAiProviderChoiceRepository) {}

  async execute(userId: number, requested: unknown): Promise<AiProviderChoice> {
    const provider = parseAiProviderId(requested);
    const account = { userId, repository: this.repository };
    if (provider == null || !(await isAiProviderOffered(provider, account))) {
      throw new AiProviderNotOfferedError();
    }
    await this.repository.set(userId, provider, uploadAiTurnedOff());
    return { offered: await offeredAiProviders(account), chosen: provider };
  }
}

export interface AiProviderUseCases {
  getChoice: GetAiProviderChoiceUseCase;
  setChoice: SetAiProviderUseCase;
}

export function createAiProviderUseCases(database: Knex): AiProviderUseCases {
  const repository = new AiProviderChoiceRepository(database);
  return {
    getChoice: new GetAiProviderChoiceUseCase(repository),
    setChoice: new SetAiProviderUseCase(repository),
  };
}
