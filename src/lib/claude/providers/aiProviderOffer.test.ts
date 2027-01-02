import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';
import {
  isAiProviderOffered,
  offeredAiProviders,
  parseAiProviderId,
  type AiProviderAccount,
} from './aiProviderOffer';
import { OPS_OWNER_EMAIL } from '../../ops/opsOwner';
import {
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../../test/fakes/builtCardModelProviders';

const emailReads: number[] = [];

function accountWith(
  email: string | null,
  emailVerified = true
): AiProviderAccount {
  return {
    userId: 7,
    repository: {
      getAccountEmail: (userId) => {
        emailReads.push(userId);
        return Promise.resolve({ email, email_verified: emailVerified });
      },
    },
  };
}

const learner = accountWith('learner@example.com');
const opsOwner = accountWith(OPS_OWNER_EMAIL);

function flagsOn(...keys: string[]) {
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: (key: string) => Promise.resolve(keys.includes(key) ? true : null),
      set: () => Promise.resolve(null),
    },
  });
}

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('MISTRAL_API_KEY', '');
  flagsOn();
  emailReads.length = 0;
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
});

describe('parseAiProviderId', () => {
  it.each(['anthropic', 'openai', 'gemini', 'mistral'])('accepts %s', (id) => {
    expect(parseAiProviderId(id)).toBe(id);
  });

  it.each(['toString', '__proto__', 'constructor', 'OpenAI', '', 7, null])(
    'rejects %s',
    (value) => {
      expect(parseAiProviderId(value)).toBeNull();
    }
  );
});

describe('isAiProviderOffered', () => {
  it('always offers Anthropic', async () => {
    expect(await isAiProviderOffered('anthropic', learner)).toBe(true);
  });

  it('offers a provider with its flag on and its key set', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    flagsOn('ai_provider_gemini');

    expect(await isAiProviderOffered('gemini', learner)).toBe(true);
  });

  it('does not offer a provider whose flag is off', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g-key');

    expect(await isAiProviderOffered('gemini', learner)).toBe(false);
  });

  it('does not offer a provider whose key is blank', async () => {
    vi.stubEnv('MISTRAL_API_KEY', '   ');
    flagsOn('ai_provider_mistral');

    expect(await isAiProviderOffered('mistral', learner)).toBe(false);
  });
});

describe('offeredAiProviders', () => {
  it('lists only Anthropic while every flag is off', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');

    expect(await offeredAiProviders(learner)).toEqual(['anthropic']);
  });

  it('lists each provider that is flagged on and has a key', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('MISTRAL_API_KEY', 'm-key');
    flagsOn('ai_provider_openai', 'ai_provider_gemini', 'ai_provider_mistral');

    expect(await offeredAiProviders(learner)).toEqual([
      'anthropic',
      'openai',
      'mistral',
    ]);
  });
});

describe("the ops owner's own account", () => {
  it.each([
    { id: 'openai', key: 'OPENAI_API_KEY' },
    { id: 'gemini', key: 'GEMINI_API_KEY' },
    { id: 'mistral', key: 'MISTRAL_API_KEY' },
  ] as const)(
    'is offered $id once it is built and keyed, its flag off',
    async ({ id, key }) => {
      onlyBuiltProviders('anthropic', id);
      vi.stubEnv(key, 'test-key');

      expect(await isAiProviderOffered(id, opsOwner)).toBe(true);
      expect(await offeredAiProviders(opsOwner)).toEqual(['anthropic', id]);
    }
  );

  it('is not offered a built provider with no key, even with its flag on', async () => {
    onlyBuiltProviders('anthropic', 'openai');
    flagsOn('ai_provider_openai');

    expect(await isAiProviderOffered('openai', opsOwner)).toBe(false);
  });

  it.each([{ flags: [] }, { flags: ['ai_provider_gemini'] }])(
    'is not offered a provider with no implementation, flags on: $flags',
    async ({ flags }) => {
      onlyBuiltProviders('anthropic');
      vi.stubEnv('GEMINI_API_KEY', 'g-key');
      flagsOn(...flags);

      expect(await isAiProviderOffered('gemini', opsOwner)).toBe(false);
    }
  );

  it('is looked up once for a whole list', async () => {
    onlyBuiltProviders('anthropic', 'openai', 'gemini', 'mistral');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    vi.stubEnv('MISTRAL_API_KEY', 'm-key');

    await offeredAiProviders(opsOwner);

    expect(emailReads).toEqual([7]);
  });
});

describe('the ops owner address while it is unconfirmed', () => {
  it('is offered no built provider whose flag is off', async () => {
    onlyBuiltProviders('anthropic', 'openai');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    const unconfirmed = accountWith(OPS_OWNER_EMAIL, false);

    expect(await isAiProviderOffered('openai', unconfirmed)).toBe(false);
    expect(await offeredAiProviders(unconfirmed)).toEqual(['anthropic']);
  });
});

describe('any other account', () => {
  it.each(['learner@example.com', null])(
    'with the address %s is not offered a built provider whose flag is off',
    async (email) => {
      onlyBuiltProviders('anthropic', 'openai');
      vi.stubEnv('OPENAI_API_KEY', 'sk-test');

      expect(await isAiProviderOffered('openai', accountWith(email))).toBe(
        false
      );
    }
  );
});
