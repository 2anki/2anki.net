import {
  chatConsentForChosenProvider,
  chatConsentProvider,
  assertChatConsentCovers,
  ChatConsentRequiredError,
} from './chatConsent';

const consentAt = new Date('2026-12-01T10:00:00Z');

describe('chatConsentProvider', () => {
  it.each([
    ['null with no consent', null, 'openai', null],
    [
      'anthropic for a consent recorded before providers were stored',
      consentAt,
      null,
      'anthropic',
    ],
    ['the recorded provider', consentAt, 'openai', 'openai'],
    [
      'anthropic for an unknown recorded value',
      consentAt,
      'not-a-provider',
      'anthropic',
    ],
  ])('is %s', (_label, at, recorded, expected) => {
    expect(
      chatConsentProvider({
        chat_consent_at: at,
        chat_consent_provider: recorded,
      })
    ).toBe(expected);
  });
});

describe('chatConsentForChosenProvider', () => {
  it.each([
    [consentAt, null, null],
    [consentAt, 'anthropic', 'anthropic'],
    [consentAt, 'openai', 'openai'],
    [null, null, 'openai'],
    [null, 'openai', null],
  ])(
    'is %s for a consent covering %s with %s chosen',
    (expected, recorded, chosen) => {
      expect(
        chatConsentForChosenProvider({
          chat_consent_at: consentAt,
          chat_consent_provider: recorded,
          ai_provider: chosen,
        })
      ).toBe(expected);
    }
  );

  it('is null when there is no consent', () => {
    expect(
      chatConsentForChosenProvider({
        chat_consent_at: null,
        chat_consent_provider: null,
        ai_provider: null,
      })
    ).toBeNull();
  });
});

describe('assertChatConsentCovers', () => {
  it.each([
    ['OpenAI with no consent', 'openai', null],
    ['Gemini with no consent', 'gemini', undefined],
    ['OpenAI with a consent for Anthropic', 'openai', 'anthropic'],
    ['Anthropic with a consent for OpenAI', 'anthropic', 'openai'],
  ] as const)('refuses %s', (_label, provider, agreed) => {
    expect(() => assertChatConsentCovers(provider, agreed)).toThrow(
      ChatConsentRequiredError
    );
  });

  it.each([
    ['OpenAI with a consent', 'openai', 'openai'],
    ['Anthropic when no company is named', 'anthropic', null],
    ['Anthropic with a consent', 'anthropic', 'anthropic'],
  ] as const)('allows %s', (_label, provider, agreed) => {
    expect(assertChatConsentCovers(provider, agreed)).toBeUndefined();
  });
});
