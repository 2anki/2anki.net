import { vi } from 'vitest';
import type { Knex } from 'knex';

const holder = vi.hoisted(() => ({ db: null as Knex | null }));

vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn(() => holder.db),
}));

import knex from 'knex';
import type Anthropic from '@anthropic-ai/sdk';

import { resolveCardModelProvider } from './resolveCardModelProvider';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';
import { readAiProviderChoicesFromDatabase } from '../../../test/fakes/aiProviderChoices';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const anthropic = {} as Anthropic;

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

async function addUser(aiProvider: string | null): Promise<number> {
  const [id] = await holder.db!('users').insert({ ai_provider: aiProvider });
  return id;
}

beforeEach(async () => {
  holder.db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await holder.db.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('ai_provider').nullable();
  });
  readAiProviderChoicesFromDatabase();
  flagsOn();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  await holder.db?.destroy();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('resolveCardModelProvider', () => {
  it('uses Anthropic for a call with no account behind it', async () => {
    const provider = await resolveCardModelProvider(
      { anonymous: true },
      anthropic
    );

    expect(provider.id).toBe('anthropic');
  });

  it('uses Anthropic for an account that has not picked a provider', async () => {
    const userId = await addUser(null);

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider.id).toBe('anthropic');
  });

  it('uses Anthropic for an account that picked Anthropic', async () => {
    const userId = await addUser('anthropic');

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider.id).toBe('anthropic');
  });

  it('uses Anthropic for a signed-in id with no users row', async () => {
    const provider = await resolveCardModelProvider(
      { userId: 4242 },
      anthropic
    );

    expect(provider.id).toBe('anthropic');
  });

  it.each(['openai', 'gemini', 'mistral'])(
    'refuses %s once it is no longer offered, never falling back',
    async (chosen) => {
      const userId = await addUser(chosen);

      await expect(
        resolveCardModelProvider({ userId }, anthropic)
      ).rejects.toBeInstanceOf(AiProviderUnavailableError);
      expect(console.warn).toHaveBeenCalledWith(
        '[ai-provider] refused a call',
        {
          provider: chosen,
          reason: 'not_offered',
        }
      );
    }
  );

  it('uses OpenAI for an account that picked it while it is offered', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    flagsOn('ai_provider_openai');
    const userId = await addUser('openai');

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider).toMatchObject({ id: 'openai', cardModel: 'gpt-6.2-sol' });
  });

  it('refuses OpenAI with its key set while its flag is off', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const userId = await addUser('openai');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'openai',
      reason: 'not_offered',
    });
  });

  it.each([
    { chosen: 'gemini', key: 'GEMINI_API_KEY' },
    { chosen: 'mistral', key: 'MISTRAL_API_KEY' },
  ])(
    'refuses $chosen while it is offered but not built',
    async ({ chosen, key }) => {
      vi.stubEnv(key, 'test-key');
      flagsOn(`ai_provider_${chosen}`);
      const userId = await addUser(chosen);

      await expect(
        resolveCardModelProvider({ userId }, anthropic)
      ).rejects.toBeInstanceOf(AiProviderUnavailableError);
      expect(console.warn).toHaveBeenCalledWith(
        '[ai-provider] refused a call',
        { provider: chosen, reason: 'not_built' }
      );
    }
  );

  it('refuses when the stored choice cannot be read', async () => {
    const userId = await addUser(null);
    await holder.db!.schema.dropTable('users');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toThrow();
  });
});
