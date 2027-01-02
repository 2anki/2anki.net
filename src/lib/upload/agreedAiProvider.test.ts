import { takeAgreedAiProvider, withUploadAiOff } from './agreedAiProvider';

describe('takeAgreedAiProvider', () => {
  it('returns the company and takes the field off the body', () => {
    const body = { 'ai-provider': 'openai', deckName: 'Biology' };

    expect(takeAgreedAiProvider(body)).toBe('openai');
    expect(body).toEqual({ deckName: 'Biology' });
  });

  it.each([[undefined], [null], [{ deckName: 'Biology' }]])(
    'returns undefined for a body without the field (%o)',
    (body) => {
      expect(takeAgreedAiProvider(body)).toBeUndefined();
    }
  );
});

describe('withUploadAiOff', () => {
  it('turns both AI settings off and keeps the rest', () => {
    expect(
      withUploadAiOff({
        deckName: 'Biology',
        'claude-ai-flashcards': 'true',
      })
    ).toEqual({
      deckName: 'Biology',
      'claude-ai-flashcards': 'false',
      'image-quiz-html-to-anki': 'false',
    });
  });
});
