import { PROVIDER_INNER_ATTEMPTS } from './spendLedger';

describe('PROVIDER_INNER_ATTEMPTS', () => {
  it('holds as many openai attempts as the provider makes', async () => {
    const { MAX_ATTEMPTS } =
      await import('../../src/lib/claude/providers/openaiCardModel');

    expect(PROVIDER_INNER_ATTEMPTS.get('openai')).toBe(MAX_ATTEMPTS);
  });

  it('holds as many mistral attempts as the provider makes', async () => {
    const { MAX_ATTEMPTS } =
      await import('../../src/lib/claude/providers/mistralCardModel');

    expect(PROVIDER_INNER_ATTEMPTS.get('mistral')).toBe(MAX_ATTEMPTS);
  });
});
