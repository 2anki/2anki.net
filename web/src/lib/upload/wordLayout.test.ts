import { describe, expect, it } from 'vitest';
import {
  asksWordLayout,
  preselectedWordLayout,
  readWordLayoutPrompt,
} from './wordLayout';

const offer = (layout: string, cards = 3) => ({
  layout,
  cards,
  filled: cards,
  sample: { front: 'Front', back: 'Back' },
});

describe('readWordLayoutPrompt', () => {
  it('reads the question the server asked', () => {
    expect(
      readWordLayoutPrompt({
        code: 'choose_word_layout',
        card_count: 6,
        blank_count: 5,
        layouts: [offer('labels')],
        best: 'labels',
        saved_layout: 'line-break',
        saved_missed: true,
      })
    ).toEqual({
      cardCount: 6,
      blankCount: 5,
      layouts: [offer('labels')],
      best: 'labels',
      savedLayout: 'line-break',
    });
  });

  it('keeps the fixed order and drops anything it does not know', () => {
    const prompt = readWordLayoutPrompt({
      code: 'choose_word_layout',
      layouts: [
        offer('term-definition'),
        offer('line-break'),
        offer('toString'),
        offer('next-line'),
        { layout: 'labels', cards: 2 },
        offer('next-line', 9),
      ],
      best: 'labels',
    });
    expect(prompt?.layouts.map((entry) => entry.layout)).toEqual([
      'next-line',
      'line-break',
      'term-definition',
    ]);
    expect(prompt?.layouts[0].cards).toBe(3);
    expect(prompt?.best).toBeNull();
  });

  it('drops a layout it does not know and its pre-selection, leaving no offer when it was the only one', () => {
    expect(
      readWordLayoutPrompt({
        code: 'choose_word_layout',
        card_count: 4,
        blank_count: 4,
        layouts: [offer('term-and-picture')],
        best: 'term-and-picture',
        saved_layout: 'term-and-picture',
      })
    ).toEqual({
      cardCount: 4,
      blankCount: 4,
      layouts: [],
      best: null,
      savedLayout: null,
    });
  });

  it('ignores any other answer', () => {
    expect(readWordLayoutPrompt({ code: 'choose_pdf_mode' })).toBeNull();
    expect(readWordLayoutPrompt(null)).toBeNull();
  });
});

describe('asksWordLayout', () => {
  const word = new File(['x'], 'Notes.DOCX');

  it('asks for one Word file', () => {
    expect(asksWordLayout(new FormData(), [word])).toBe(true);
  });

  it.each([
    ['several files', [word, word], {}],
    ['a PDF', [new File(['x'], 'notes.pdf')], {}],
    ['a picked layout', [word], { 'rescue-rule': 'labels' }],
    ['a deck kept as it is', [word], { 'word-layout': 'as-is' }],
    ['Claude', [word], { 'claude-ai-flashcards': 'true' }],
  ])('does not ask for %s', (_label, files, fields) => {
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);
    expect(asksWordLayout(formData, files)).toBe(false);
  });
});

describe('preselectedWordLayout', () => {
  const prompt = (layouts: string[], best: string | null) =>
    readWordLayoutPrompt({
      code: 'choose_word_layout',
      card_count: 4,
      blank_count: 4,
      layouts: layouts.map((layout) => offer(layout)),
      best,
    })!;

  it.each([
    [
      'the best offer',
      ['next-line', 'term-definition'],
      'term-definition',
      'term-definition',
    ],
    [
      'the best offer, next-line included',
      ['next-line', 'labels'],
      'next-line',
      'next-line',
    ],
    [
      'the first offer without a best',
      ['labels', 'line-break'],
      null,
      'labels',
    ],
    ['nothing when only paragraph pairs fit', ['next-line'], 'next-line', null],
    ['nothing when no layout fits', [], null, null],
  ])('picks %s', (_label, layouts, best, expected) => {
    expect(preselectedWordLayout(prompt(layouts, best))).toBe(expected);
  });
});
