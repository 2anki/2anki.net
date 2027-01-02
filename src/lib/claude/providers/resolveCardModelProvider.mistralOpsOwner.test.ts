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
import { OPS_OWNER_EMAIL } from '../../ops/opsOwner';
import { readAiProviderChoicesFromDatabase } from '../../../test/fakes/aiProviderChoices';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';

const anthropic = {} as Anthropic;

function noFlagIsOn() {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
}

async function addUser(email: string, emailVerified = true): Promise<number> {
  const [id] = await holder.db!('users').insert({
    ai_provider: 'mistral',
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
  noFlagIsOn();
  vi.stubEnv('MISTRAL_API_KEY', 'mistral-ops-owner-test');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  await holder.db?.destroy();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the real Mistral provider while ai_provider_mistral is off', () => {
  it('is used for the confirmed ops owner who stored it', async () => {
    const userId = await addUser(OPS_OWNER_EMAIL);

    const provider = await resolveCardModelProvider({ userId }, anthropic);

    expect(provider).toMatchObject({
      id: 'mistral',
      cardModel: 'mistral-large-4-0',
    });
  });

  it.each([
    { who: 'a learner', email: 'learner@example.com', confirmed: true },
    {
      who: 'the ops owner address while it is unconfirmed',
      email: OPS_OWNER_EMAIL,
      confirmed: false,
    },
  ])('is refused for $who who stored it', async ({ email, confirmed }) => {
    const userId = await addUser(email, confirmed);

    await expect(
      resolveCardModelProvider({ userId }, anthropic)
    ).rejects.toBeInstanceOf(AiProviderUnavailableError);
    expect(console.warn).toHaveBeenCalledWith('[ai-provider] refused a call', {
      provider: 'mistral',
      reason: 'not_offered',
    });
  });
});
