import { describe, expect, it } from 'vitest';

import {
  deckOptions,
  initialSelection,
  parseNeedsChoice,
  selectionModeFor,
  selectedCardCount,
  type PhotoChoiceOption,
} from './photoChoice';

function option(
  id: PhotoChoiceOption['id'],
  overrides: Partial<PhotoChoiceOption> = {}
): PhotoChoiceOption {
  return {
    id,
    title: `Title ${id}`,
    description: `Description ${id}`,
    estimatedCards: 2,
    sampleCard: { front: `Front ${id}`, back: `Back ${id}` },
    route: id === 'diagram' ? 'image-occlusion' : 'deck',
    ...overrides,
  };
}

describe('selectionModeFor', () => {
  it.each([
    [['sentence', 'vocabulary', 'sentence_and_vocabulary'], 'single'],
    [['sentence', 'vocabulary'], 'single'],
    [['terms', 'key_facts', 'diagram'], 'multiple'],
    [['terms', 'questions'], 'multiple'],
    [['key_facts'], 'multiple'],
    [['sentence', 'terms'], 'single'],
    [['vocabulary', 'diagram'], 'single'],
  ] as const)('%j picks %s', (ids, mode) => {
    expect(selectionModeFor([...ids])).toBe(mode);
  });

  it('ignores the diagram option when deciding', () => {
    expect(selectionModeFor(['diagram'])).toBe('multiple');
  });
});

describe('parseNeedsChoice', () => {
  const valid = {
    status: 'needs_choice',
    seen: 'A screenshot with one line of Japanese.',
    extractedText: '今日はいい天気ですね',
    nothingToStudy: false,
    suggestedOptionId: 'sentence',
    options: [
      {
        id: 'sentence',
        title: 'A sentence card',
        description: 'The full line on the front.',
        estimatedCards: 1,
        sampleCard: { front: 'f', back: 'b' },
        route: 'deck',
      },
    ],
  };

  it('accepts a well-formed response', () => {
    expect(parseNeedsChoice(valid)).toEqual(valid);
  });

  it('returns null for a body without the needs_choice status', () => {
    expect(parseNeedsChoice({ ...valid, status: undefined })).toBeNull();
    expect(parseNeedsChoice(null)).toBeNull();
    expect(parseNeedsChoice('needs_choice')).toBeNull();
  });

  it('drops an option id outside the closed set', () => {
    const parsed = parseNeedsChoice({
      ...valid,
      options: [...valid.options, { ...valid.options[0], id: 'mnemonics' }],
    });
    expect(parsed?.options.map((o) => o.id)).toEqual(['sentence']);
  });

  it('drops an option whose fields have the wrong shape', () => {
    const parsed = parseNeedsChoice({
      ...valid,
      options: [
        valid.options[0],
        { ...valid.options[0], id: 'vocabulary', title: 42 },
        { ...valid.options[0], id: 'terms', route: 'elsewhere' },
      ],
    });
    expect(parsed?.options.map((o) => o.id)).toEqual(['sentence']);
  });

  it('keeps an option without a sample card', () => {
    const parsed = parseNeedsChoice({
      ...valid,
      options: [
        {
          id: 'diagram',
          title: 'The labelled diagram',
          description: 'Hide each label.',
          estimatedCards: 4,
          route: 'image-occlusion',
        },
      ],
    });
    expect(parsed?.options[0]).toMatchObject({
      id: 'diagram',
      sampleCard: null,
    });
  });

  it('reads a nothing-to-study response with no options', () => {
    const parsed = parseNeedsChoice({
      status: 'needs_choice',
      seen: 'A photo of a cat on a sofa.',
      extractedText: '',
      nothingToStudy: true,
      options: [],
    });
    expect(parsed).toEqual({
      status: 'needs_choice',
      seen: 'A photo of a cat on a sofa.',
      extractedText: '',
      nothingToStudy: true,
      suggestedOptionId: null,
      options: [],
    });
  });
});

describe('initialSelection', () => {
  it('preselects the suggested option for a single pick', () => {
    const options = [option('sentence'), option('vocabulary')];
    expect(initialSelection(options, 'vocabulary')).toEqual(['vocabulary']);
  });

  it('falls back to the first option when the suggestion is not offered', () => {
    const options = [option('sentence'), option('vocabulary')];
    expect(initialSelection(options, 'terms')).toEqual(['sentence']);
  });

  it('checks every part for several parts', () => {
    const options = [option('terms'), option('key_facts')];
    expect(initialSelection(options, 'terms')).toEqual(['terms', 'key_facts']);
  });

  it('never selects an image-occlusion option', () => {
    const options = [option('diagram'), option('terms')];
    expect(initialSelection(options, 'diagram')).toEqual(['terms']);
  });
});

describe('deckOptions', () => {
  it('leaves out the options that route to Image occlusion', () => {
    expect(
      deckOptions([option('terms'), option('diagram')]).map((o) => o.id)
    ).toEqual(['terms']);
  });
});

describe('selectedCardCount', () => {
  it('sums the estimates of the selected options', () => {
    const options = [
      option('terms', { estimatedCards: 6 }),
      option('key_facts', { estimatedCards: 4 }),
      option('questions', { estimatedCards: 3 }),
    ];
    expect(selectedCardCount(options, ['terms', 'questions'])).toBe(9);
  });
});
