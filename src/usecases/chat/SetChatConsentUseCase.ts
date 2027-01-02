import type { Knex } from 'knex';

import UsersRepository from '../../data_layer/UsersRepository';
import type { CardModelProviderId } from '../../lib/claude/providers/CardModelProvider';

export interface IChatConsentRepository {
  setChatConsent(userId: number, provider: CardModelProviderId): Promise<void>;
}

export class SetChatConsentUseCase {
  constructor(private readonly usersRepo: IChatConsentRepository) {}

  execute(userId: number, provider: CardModelProviderId): Promise<void> {
    return this.usersRepo.setChatConsent(userId, provider);
  }
}

export function createSetChatConsentUseCase(
  database: Knex
): SetChatConsentUseCase {
  return new SetChatConsentUseCase(new UsersRepository(database));
}
