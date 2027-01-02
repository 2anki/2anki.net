import {
  AiProviderConsentRequiredError,
  assertAiProviderConsent,
} from './AiProviderConsentRequiredError';
import type { CardModelProviderId } from './CardModelProvider';

describe('assertAiProviderConsent', () => {
  it.each<[CardModelProviderId, CardModelProviderId | null]>([
    ['anthropic', null],
    ['anthropic', 'anthropic'],
    ['openai', 'openai'],
    ['gemini', 'gemini'],
    ['mistral', 'mistral'],
  ])('lets %s through when the agreement is %s', (provider, agreed) => {
    expect(assertAiProviderConsent(provider, agreed)).toBeUndefined();
  });

  it.each<[CardModelProviderId, CardModelProviderId | null]>([
    ['openai', null],
    ['openai', 'anthropic'],
    ['gemini', 'openai'],
    ['mistral', null],
    ['anthropic', 'openai'],
  ])(
    'refuses %s with a 409 consent_required when the agreement is %s',
    (provider, agreed) => {
      expect(() => assertAiProviderConsent(provider, agreed)).toThrow(
        expect.objectContaining({
          constructor: AiProviderConsentRequiredError,
          status: 409,
          code: 'consent_required',
        })
      );
    }
  );
});
