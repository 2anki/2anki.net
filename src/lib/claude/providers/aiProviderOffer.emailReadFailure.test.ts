import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';
import { isAiProviderOffered } from './aiProviderOffer';
import {
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../../test/fakes/builtCardModelProviders';

beforeEach(() => {
  onlyBuiltProviders('anthropic', 'openai');
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  __setFeatureFlagDependencies({
    repository: {
      getAll: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(null),
    },
  });
});

afterEach(() => {
  restoreBuiltProviders();
  __resetFeatureFlagModuleForTests();
  vi.unstubAllEnvs();
});

describe('a built provider whose flag is off, when the account email cannot be read', () => {
  it('rejects with the read error instead of offering the provider', async () => {
    const readError = new Error('the account email could not be read');

    await expect(
      isAiProviderOffered('openai', {
        userId: 7,
        repository: { getAccountEmail: () => Promise.reject(readError) },
      })
    ).rejects.toBe(readError);
  });
});
