import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';
import {
  isAiProviderOffered,
  offeredAiProviders,
  parseAiProviderId,
} from './aiProviderOffer';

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
});

afterEach(() => {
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
    expect(await isAiProviderOffered('anthropic')).toBe(true);
  });

  it('offers a provider with its flag on and its key set', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g-key');
    flagsOn('ai_provider_gemini');

    expect(await isAiProviderOffered('gemini')).toBe(true);
  });

  it('does not offer a provider whose flag is off', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'g-key');

    expect(await isAiProviderOffered('gemini')).toBe(false);
  });

  it('does not offer a provider whose key is blank', async () => {
    vi.stubEnv('MISTRAL_API_KEY', '   ');
    flagsOn('ai_provider_mistral');

    expect(await isAiProviderOffered('mistral')).toBe(false);
  });
});

describe('offeredAiProviders', () => {
  it('lists only Anthropic while every flag is off', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');

    expect(await offeredAiProviders()).toEqual(['anthropic']);
  });

  it('lists each provider that is flagged on and has a key', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    vi.stubEnv('MISTRAL_API_KEY', 'm-key');
    flagsOn('ai_provider_openai', 'ai_provider_gemini', 'ai_provider_mistral');

    expect(await offeredAiProviders()).toEqual([
      'anthropic',
      'openai',
      'mistral',
    ]);
  });
});
