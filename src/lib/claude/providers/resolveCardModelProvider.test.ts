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
import { BUILT_CARD_MODEL_PROVIDERS } from './builtCardModelProviders';
import { OPS_OWNER_EMAIL } from '../../ops/opsOwner';
import {
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../../test/fakes/builtCardModelProviders';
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

async function addUser(
  aiProvider: string | null,
  email = 'learner@example.com',
  emailVerified = true
): Promise<number> {
  const [id] = await holder.db!('users').insert({
    ai_provider: aiProvider,
    email,
    email_verified: emailVerified,
  });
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
    t.string('email').nullable();
    t.boolean('email_verified').notNullable().defaultTo(false);
    t.string('ai_provider').nullable();
  });
  readAiProviderChoicesFromDatabase();
  flagsOn();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  await holder.db?.destroy();
  restoreBuiltProviders();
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

  it('uses Gemini for an account that picked it while it is offered', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    flagsOn('ai_provider_gemini');
    const userId = await addUser('gemini');

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider).toMatchObject({
      id: 'gemini',
      cardModel: 'gemini-3.8-flash',
    });
  });

  it('refuses Gemini with its key set while its flag is off', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    const userId = await addUser('gemini');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'gemini',
      reason: 'not_offered',
    });
  });

  it('refuses a provider that is offered but not built', async () => {
    onlyBuiltProviders('anthropic');
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    flagsOn('ai_provider_gemini');
    const userId = await addUser('gemini');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'gemini',
      reason: 'not_built',
    });
  });

  it('uses a built provider with its key and flag set for an ordinary account', async () => {
    onlyBuiltProviders('anthropic', 'gemini');
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    flagsOn('ai_provider_gemini');
    const userId = await addUser('gemini');

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider.id).toBe('gemini');
  });

  it('uses a built provider for the ops owner while its flag is off', async () => {
    onlyBuiltProviders('anthropic', 'gemini');
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    const userId = await addUser('gemini', OPS_OWNER_EMAIL);

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider.id).toBe('gemini');
  });

  it.each([
    {
      who: 'another account',
      email: 'learner@example.com',
      confirmed: true,
      key: 'g-key',
      built: true,
    },
    {
      who: 'the ops owner address while it is unconfirmed',
      email: OPS_OWNER_EMAIL,
      confirmed: false,
      key: 'g-key',
      built: true,
    },
    {
      who: 'the ops owner with no key set',
      email: OPS_OWNER_EMAIL,
      confirmed: true,
      key: '',
      built: true,
    },
    {
      who: 'the ops owner before it is built',
      email: OPS_OWNER_EMAIL,
      confirmed: true,
      key: 'g-key',
      built: false,
    },
  ])(
    'refuses a provider whose flag is off for $who',
    async ({ email, confirmed, key, built }) => {
      onlyBuiltProviders('anthropic', ...(built ? (['gemini'] as const) : []));
      vi.stubEnv('GEMINI_API_KEY', key);
      const userId = await addUser('gemini', email, confirmed);

      await expect(
        resolveCardModelProvider({ userId }, anthropic)
      ).rejects.toBeInstanceOf(AiProviderUnavailableError);
      expect(console.warn).toHaveBeenCalledWith(
        '[ai-provider] refused a call',
        { provider: 'gemini', reason: 'not_offered' }
      );
    }
  );

  it('lists every built provider under the id it answers to', () => {
    vi.stubEnv('OPENAI_API_KEY', 'test-key');
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    vi.stubEnv('MISTRAL_API_KEY', 'test-key');

    const listed = [...BUILT_CARD_MODEL_PROVIDERS.keys()];
    const answering = [...BUILT_CARD_MODEL_PROVIDERS.values()].map(
      (build) => build(anthropic).id
    );

    expect(listed).toContain('anthropic');
    expect(answering).toEqual(listed);
  });

  it('uses Mistral for an account that picked it while it is offered', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test');
    flagsOn('ai_provider_mistral');
    const userId = await addUser('mistral');

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider).toMatchObject({
      id: 'mistral',
      cardModel: 'mistral-large-4-0',
    });
  });

  it('refuses Mistral with its key set while its flag is off', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'mistral-test');
    const userId = await addUser('mistral');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'mistral',
      reason: 'not_offered',
    });
  });

  it('refuses Mistral with its flag on while its key is empty', async () => {
    vi.stubEnv('MISTRAL_API_KEY', '');
    flagsOn('ai_provider_mistral');
    const userId = await addUser('mistral');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'mistral',
      reason: 'not_offered',
    });
  });

  it('refuses when the stored choice cannot be read', async () => {
    const userId = await addUser(null);
    await holder.db!.schema.dropTable('users');

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toThrow();
  });
});
