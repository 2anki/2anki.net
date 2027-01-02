import type { Knex } from 'knex';

import type { OpsOwnerAccount } from '../lib/ops/opsOwner';

export interface IAiProviderChoiceRepository {
  get(userId: number): Promise<string | null>;
  set(
    userId: number,
    provider: string,
    cardOptionsOnChange: Record<string, string>
  ): Promise<void>;
  getAccountEmail(userId: number): Promise<OpsOwnerAccount | null>;
}

interface StoredChoice {
  ai_provider: string | null;
  card_options: Record<string, unknown> | null;
}

// An account that never picked a provider has been using Anthropic.
const DEFAULT_PROVIDER = 'anthropic';

export class AiProviderChoiceRepository implements IAiProviderChoiceRepository {
  constructor(private readonly database: Knex) {}

  async get(userId: number): Promise<string | null> {
    const row = (await this.database('users')
      .select('ai_provider')
      .where({ id: userId })
      .first()) as { ai_provider: string | null } | undefined;
    return row?.ai_provider ?? null;
  }

  buildLockedReadQuery(userId: number) {
    return this.database('users')
      .select('ai_provider', 'card_options')
      .where({ id: userId })
      .first()
      .forUpdate();
  }

  buildChangeQuery(
    userId: number,
    provider: string,
    cardOptions: Record<string, unknown>
  ) {
    return this.database('users')
      .where({ id: userId })
      .update({
        ai_provider: provider,
        card_options: JSON.stringify(cardOptions),
      });
  }

  // The options hold the consent to send files to the old provider, so they
  // change in the same write as the provider or not at all.
  async set(
    userId: number,
    provider: string,
    cardOptionsOnChange: Record<string, string>
  ): Promise<void> {
    await this.database.transaction(async (trx) => {
      const account = new AiProviderChoiceRepository(trx);
      const stored = (await account.buildLockedReadQuery(userId)) as
        | StoredChoice
        | undefined;
      if ((stored?.ai_provider ?? DEFAULT_PROVIDER) === provider) {
        await trx('users')
          .where({ id: userId })
          .update({ ai_provider: provider });
        return;
      }
      await account.buildChangeQuery(userId, provider, {
        ...stored?.card_options,
        ...cardOptionsOnChange,
      });
    });
  }

  async getAccountEmail(userId: number): Promise<OpsOwnerAccount | null> {
    const row = (await this.database('users')
      .select('email', 'email_verified')
      .where({ id: userId })
      .first()) as OpsOwnerAccount | undefined;
    return row ?? null;
  }
}
