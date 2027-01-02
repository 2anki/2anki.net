import type { Knex } from 'knex';

import {
  AiProviderChoiceRepository,
  type IAiProviderChoiceRepository,
} from '../../data_layer/AiProviderChoiceRepository';
import UsersRepository from '../../data_layer/UsersRepository';
import type { CardModelProviderId } from '../../lib/claude/providers/CardModelProvider';
import { parseAiProviderId } from '../../lib/claude/providers/aiProviderOffer';

export interface IChatConsentRepository {
  setChatConsent(userId: number, provider: CardModelProviderId): Promise<void>;
}

export class SetChatConsentUseCase {
  constructor(
    private readonly usersRepo: IChatConsentRepository,
    private readonly choiceRepo: IAiProviderChoiceRepository
  ) {}

  async execute(userId: number): Promise<void> {
    const chosen = parseAiProviderId(await this.choiceRepo.get(userId));
    return this.usersRepo.setChatConsent(userId, chosen ?? 'anthropic');
  }
}

export function createSetChatConsentUseCase(
  database: Knex
): SetChatConsentUseCase {
  return new SetChatConsentUseCase(
    new UsersRepository(database),
    new AiProviderChoiceRepository(database)
  );
}
