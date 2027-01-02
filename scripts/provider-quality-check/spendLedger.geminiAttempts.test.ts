import { PROVIDER_INNER_ATTEMPTS } from './spendLedger';

describe('PROVIDER_INNER_ATTEMPTS for Gemini', () => {
  it('holds as many gemini attempts as the provider makes', async () => {
    const { MAX_ATTEMPTS } =
      await import('../../src/lib/claude/providers/geminiCardModel');

    expect(PROVIDER_INNER_ATTEMPTS.get('gemini')).toBe(MAX_ATTEMPTS);
  });
});
