import { blindFixture, shuffled, type RandomInt } from './blinding';

const alwaysFirst: RandomInt = () => 0;
const neverSwap: RandomInt = (maxExclusive) => maxExclusive - 1;

describe('blindFixture', () => {
  const outputs = [
    { provider: 'anthropic' as const, output: 'cards from anthropic' },
    { provider: 'openai' as const, output: 'cards from openai' },
    { provider: 'gemini' as const, output: 'cards from gemini' },
  ];

  it('labels outputs A, B, C in shuffled order and keeps the key apart', () => {
    const { blinded, key } = blindFixture(outputs, alwaysFirst);

    expect(blinded).toEqual([
      { label: 'A', output: 'cards from openai' },
      { label: 'B', output: 'cards from gemini' },
      { label: 'C', output: 'cards from anthropic' },
    ]);
    expect(key).toEqual({ A: 'openai', B: 'gemini', C: 'anthropic' });
  });

  it('puts no provider name in the blinded entries', () => {
    const { blinded } = blindFixture(outputs, alwaysFirst);

    expect(JSON.stringify(blinded)).not.toMatch(/"provider"/);
    expect(blinded.map((entry) => Object.keys(entry))).toEqual([
      ['label', 'output'],
      ['label', 'output'],
      ['label', 'output'],
    ]);
  });

  it('maps every label back to the output it hides', () => {
    const { blinded, key } = blindFixture(outputs, alwaysFirst);

    for (const entry of blinded) {
      expect(entry.output).toBe(`cards from ${key[entry.label]}`);
    }
  });

  it('refuses more outputs than there are labels', () => {
    const five = ['anthropic', 'openai', 'gemini', 'mistral', 'anthropic'].map(
      (provider) => ({
        provider: provider as 'anthropic',
        output: provider,
      })
    );

    expect(() => blindFixture(five, alwaysFirst)).toThrow(/At most 4/);
  });
});

describe('shuffled', () => {
  it('keeps the order when the random source never swaps', () => {
    expect(shuffled([1, 2, 3, 4], neverSwap)).toEqual([1, 2, 3, 4]);
  });

  it('returns a permutation and leaves the input alone', () => {
    const input = [1, 2, 3, 4];

    const result = shuffled(input, alwaysFirst);

    expect([...result].sort()).toEqual([1, 2, 3, 4]);
    expect(input).toEqual([1, 2, 3, 4]);
  });
});
