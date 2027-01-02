import type { Knex } from 'knex';

export interface IAiProviderChoiceRepository {
  get(userId: number): Promise<string | null>;
  set(userId: number, provider: string): Promise<void>;
  getAccountEmail(userId: number): Promise<string | null>;
}

export class AiProviderChoiceRepository implements IAiProviderChoiceRepository {
  constructor(private readonly database: Knex) {}

  async get(userId: number): Promise<string | null> {
    const row = (await this.database('users')
      .select('ai_provider')
      .where({ id: userId })
      .first()) as { ai_provider: string | null } | undefined;
    return row?.ai_provider ?? null;
  }

  async set(userId: number, provider: string): Promise<void> {
    await this.database('users')
      .where({ id: userId })
      .update({ ai_provider: provider });
  }

  async getAccountEmail(userId: number): Promise<string | null> {
    const row = (await this.database('users')
      .select('email')
      .where({ id: userId })
      .first()) as { email: string | null } | undefined;
    return row?.email ?? null;
  }
}
