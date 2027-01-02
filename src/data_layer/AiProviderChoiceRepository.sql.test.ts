import knex from 'knex';

import { AiProviderChoiceRepository } from './AiProviderChoiceRepository';

describe('AiProviderChoiceRepository generated SQL', () => {
  const pg = knex({ client: 'pg' });
  const repository = new AiProviderChoiceRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('locks the account row it reads before a change', () => {
    const { sql, bindings } = repository.buildLockedReadQuery(7).toSQL();

    expect(sql).toBe(
      'select "ai_provider", "card_options" from "users" where "id" = ? limit ? for update'
    );
    expect(bindings).toEqual([7, 1]);
  });

  it('writes the provider and the card options in one statement', () => {
    const { sql, bindings } = repository
      .buildChangeQuery(7, 'openai', { 'claude-ai-flashcards': 'false' })
      .toSQL();

    expect(sql).toBe(
      'update "users" set "ai_provider" = ?, "card_options" = ? where "id" = ?'
    );
    expect(bindings).toEqual(['openai', '{"claude-ai-flashcards":"false"}', 7]);
  });
});
