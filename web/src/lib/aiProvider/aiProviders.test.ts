import { describe, expect, it } from 'vitest';
import {
  aiProviderCompany,
  offeredAiProviderIds,
  parseAiProviderId,
} from './aiProviders';

describe('aiProviderCompany', () => {
  it.each([
    [null, 'Anthropic'],
    [undefined, 'Anthropic'],
    ['anthropic', 'Anthropic'],
    ['openai', 'OpenAI'],
    ['gemini', 'Google'],
    ['mistral', 'Mistral AI'],
    ['toString', 'Anthropic'],
  ])('names %s as %s', (chosen, company) => {
    expect(aiProviderCompany(chosen)).toBe(company);
  });
});

describe('parseAiProviderId', () => {
  it.each(['constructor', '__proto__', 'OPENAI', '', 7])(
    'refuses %s',
    (value) => {
      expect(parseAiProviderId(value)).toBeNull();
    }
  );
});

describe('offeredAiProviderIds', () => {
  it('keeps the known ids in the fixed order and drops unknown ones', () => {
    expect(
      offeredAiProviderIds({
        offered: ['mistral', 'bogus', 'anthropic'],
        chosen: null,
      })
    ).toEqual(['anthropic', 'mistral']);
  });

  it('offers nothing without a session', () => {
    expect(offeredAiProviderIds(null)).toEqual([]);
  });
});
