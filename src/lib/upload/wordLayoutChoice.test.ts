import {
  blankShareBucket,
  isWordLayoutChoice,
  toWordLayoutChoiceResponse,
  withoutWordLayoutFields,
  WordLayoutChoiceError,
  type WordLayoutChoice,
} from './wordLayoutChoice';

const choice: WordLayoutChoice = {
  cardCount: 8,
  blankCount: 6,
  offers: [
    {
      layout: 'labels',
      cards: 4,
      filled: 4,
      sample: { front: 'Mitosis', back: 'Cell division' },
    },
  ],
  best: 'labels',
  savedLayout: 'line-break',
};

describe('wordLayoutChoice', () => {
  it('keeps the person’s text out of the error message', () => {
    const error = new WordLayoutChoiceError(choice);
    expect(error.message).toBe('word_layout_choice');
    expect(error.name).toBe('WordLayoutChoiceError');
    expect(error.choice).toBe(choice);
  });

  it('answers with the fields the upload page reads', () => {
    expect(toWordLayoutChoiceResponse(choice)).toEqual({
      code: 'choose_word_layout',
      card_count: 8,
      blank_count: 6,
      layouts: choice.offers,
      best: 'labels',
      saved_layout: 'line-break',
      saved_missed: true,
    });
  });

  it('accepts a choice that crossed the worker boundary and refuses a forged one', () => {
    expect(isWordLayoutChoice(JSON.parse(JSON.stringify(choice)))).toBe(true);
    expect(
      isWordLayoutChoice({
        ...choice,
        offers: [{ ...choice.offers[0], layout: 'toString' }],
      })
    ).toBe(false);
    expect(isWordLayoutChoice({ ...choice, best: 'columns' })).toBe(false);
  });

  it.each([
    [8, 8, '100'],
    [8, 6, '75-99'],
    [8, 4, '50-74'],
  ])('buckets %i cards with %i blank as %s', (cards, blank, bucket) => {
    expect(
      blankShareBucket({ ...choice, cardCount: cards, blankCount: blank })
    ).toBe(bucket);
  });

  it('removes the question, the saved layout and a picked layout, nothing else', () => {
    expect(
      withoutWordLayoutFields({
        'ask-word-layout': 'true',
        'word-layout': 'labels',
        'rescue-rule': 'line-break',
        cloze: 'false',
      })
    ).toEqual({ cloze: 'false' });
    expect(withoutWordLayoutFields({ 'rescue-rule': 'heading' })).toEqual({
      'rescue-rule': 'heading',
    });
  });
});
