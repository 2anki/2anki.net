import { PROMPT_VERSION, promptVersionFor } from './ClaudeService';

describe('promptVersionFor', () => {
  it('keeps the shared version for a provider without its own instructions', () => {
    expect(promptVersionFor({})).toBe(PROMPT_VERSION);
  });

  it('gives a provider with its own instructions a version that follows them', () => {
    const first = promptVersionFor({ cardInstructions: 'Ask full questions.' });
    const second = promptVersionFor({ cardInstructions: 'Ask one question.' });

    expect(new Set([PROMPT_VERSION, first, second]).size).toBe(3);
  });
});
