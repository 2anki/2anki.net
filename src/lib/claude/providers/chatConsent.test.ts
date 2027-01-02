import {
  chatConsentForChosenProvider,
  chatConsentProvider,
  sendsToUnconsentedProvider,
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

describe('sendsToUnconsentedProvider', () => {
  it.each([
    ['no consent with OpenAI chosen', null, 'openai', true],
    ['a consent covering the chosen provider', consentAt, 'openai', false],
    ['no consent with Anthropic chosen', null, 'anthropic', false],
    ['no consent and no choice', null, null, false],
    ['no consent and an unknown stored choice', null, 'not-a-provider', false],
    [
      'a consent and an unknown stored choice',
      consentAt,
      'not-a-provider',
      false,
    ],
  ])('is %s for %s', (_label, at, chosen, expected) => {
    expect(
      sendsToUnconsentedProvider({ chat_consent_at: at, ai_provider: chosen })
    ).toBe(expected);
  });
});
