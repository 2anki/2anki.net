import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import {
  QUESTION_ANSWER_PAIRS,
  TERM_DEFINITION_PAIRS,
  wordLayouts,
  type WordLayout,
} from '../../../test/fakes/wordQuestionAnswerDocx';
import {
  WordLayoutChoiceError,
  type WordLayoutChoice,
} from '../../../lib/upload/wordLayoutChoice';

function toggle(front: string): string {
  return `<div class='toggle'>${front}</div>`;
}

function termCards(): [string, string][] {
  return TERM_DEFINITION_PAIRS.map(([term, definition]) => [
    toggle(term),
    `<p>${definition}</p>`,
  ]);
}

describe('PrepareDeck: Word layout picker', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  beforeEach(() => setupTests());

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function convert(
    layout: WordLayout,
    options: Record<string, string> = {},
    cardLimit?: number
  ) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name: `${layout}.docx`,
      files: [{ name: `${layout}.docx`, contents: wordLayouts[layout]() }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        ...options,
      }),
      noLimits: cardLimit == null,
      cardLimit,
      workspace,
    });
    const cards = result?.deck.flatMap((deck) => deck.cards) ?? [];
    return {
      faces: cards.map((card) => [card.name, card.back]),
      blankBackCount: result?.blankBackCount ?? 0,
      cardCount: result?.cardCount ?? 0,
      wordLayout: result?.wordLayout,
    };
  }

  async function askFor(
    layout: WordLayout,
    options: Record<string, string> = {},
    cardLimit?: number
  ): Promise<WordLayoutChoice> {
    const attempt = convert(
      layout,
      { 'ask-word-layout': 'true', ...options },
      cardLimit
    );
    const error = await attempt.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(WordLayoutChoiceError);
    return (error as WordLayoutChoiceError).choice;
  }

  describe('documents the automatic pass leaves alone', () => {
    it.each<WordLayout>([
      'termThenDefinitionParagraphs',
      'numberedTermThenDefinition',
      'customLabelLines',
      'customLabelInOneParagraph',
      'termLineBreakDefinition',
    ])('%s ships mostly blank without a layout', async (layout) => {
      const { blankBackCount, cardCount } = await convert(layout);
      expect(cardCount).toBeGreaterThan(0);
      expect(blankBackCount).toBe(cardCount);
    });
  });

  describe('each forced layout fills the backs of the layout it names', () => {
    it.each<[WordLayout, string]>([
      ['termThenDefinitionParagraphs', 'next-line'],
      ['numberedTermThenDefinition', 'next-line'],
      ['customLabelLines', 'labels'],
      ['customLabelInOneParagraph', 'labels'],
      ['termLineBreakDefinition', 'line-break'],
    ])('%s with %s', async (layout, rule) => {
      const { faces, blankBackCount, wordLayout } = await convert(layout, {
        'rescue-rule': rule,
      });
      expect(faces).toEqual(termCards());
      expect(blankBackCount).toBe(0);
      expect(wordLayout).toEqual({ layout: rule, source: 'picked' });
    });

    it('pairs two questions the automatic pass needs three of', async () => {
      const { faces, blankBackCount } = await convert(
        'twoQuestionAnswerParagraphs',
        { 'rescue-rule': 'next-line' }
      );
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.slice(0, 2).map(([question, answer]) => [
          toggle(question),
          `<p>${answer}</p>`,
        ])
      );
      expect(blankBackCount).toBe(0);
    });
  });

  describe('the dry run', () => {
    it('offers only the layouts that fill the backs, in the fixed order', async () => {
      const choice = await askFor('termLineBreakDefinition');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'line-break',
      ]);
      expect(choice).toMatchObject({
        cardCount: 3,
        blankCount: 3,
        best: 'line-break',
        savedLayout: null,
      });
      expect(choice.offers[0]).toEqual({
        layout: 'line-break',
        cards: 3,
        filled: 3,
        sample: { front: 'Frontal bone', back: 'Forms the forehead' },
      });
    });

    it('lists several layouts in order and marks the most specific best on a tie', async () => {
      const choice = await askFor('customLabelLines');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'next-line',
        'labels',
      ]);
      expect(choice.best).toBe('labels');
      expect(choice.offers[1].sample).toEqual({
        front: 'Frontal bone',
        back: 'Forms the forehead',
      });
    });

    it('does not offer labels or line breaks to a document without them', async () => {
      const choice = await askFor('termThenDefinitionParagraphs');
      expect(choice.offers.map((offer) => offer.layout)).toEqual(['next-line']);
    });

    it('agrees with the forced conversion on the card count', async () => {
      const choice = await askFor('customLabelLines');
      for (const offer of choice.offers) {
        const forced = await convert('customLabelLines', {
          'rescue-rule': offer.layout,
        });
        expect(forced.cardCount).toBe(offer.cards);
      }
    });

    it('agrees with the forced conversion under a card limit', async () => {
      const choice = await askFor('termLineBreakDefinition', {}, 2);
      const forced = await convert(
        'termLineBreakDefinition',
        { 'rescue-rule': 'line-break' },
        2
      );
      expect(choice.offers[0].cards).toBe(2);
      expect(forced.cardCount).toBe(2);
    });

    it('offers nothing for a document no layout fits', async () => {
      const choice = await askFor('letteredOptions');
      expect(choice.offers).toEqual([]);
      expect(choice.best).toBeNull();
    });

    it('never asks about a document that converts fine', async () => {
      const result = await convert('questionThenAnswerParagraphs', {
        'ask-word-layout': 'true',
      });
      expect(result.blankBackCount).toBe(0);
      expect(result.wordLayout).toBeUndefined();
    });
  });

  describe('the saved choice', () => {
    it('ships the deck when the saved layout fits', async () => {
      const { faces, blankBackCount, wordLayout } = await convert(
        'customLabelLines',
        { 'ask-word-layout': 'true', 'word-layout': 'labels' }
      );
      expect(faces).toEqual(termCards());
      expect(blankBackCount).toBe(0);
      expect(wordLayout).toEqual({ layout: 'labels', source: 'saved' });
    });

    it('asks and names the saved layout when it does not fit', async () => {
      const choice = await askFor('termLineBreakDefinition', {
        'word-layout': 'labels',
      });
      expect(choice.savedLayout).toBe('labels');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'line-break',
      ]);
    });

    it('is ignored without the question, so other callers convert as before', async () => {
      const result = await convert('customLabelLines', {
        'word-layout': 'labels',
      });
      expect(result.blankBackCount).toBe(result.cardCount);
      expect(result.wordLayout).toBeUndefined();
    });
  });

  describe('ways out', () => {
    it('delivers the deck as it is', async () => {
      const today = await convert('customLabelLines');
      const asIs = await convert('customLabelLines', {
        'word-layout': 'as-is',
      });
      expect(asIs.faces).toEqual(today.faces);
      expect(asIs.blankBackCount).toBe(today.blankBackCount);
      expect(asIs.wordLayout).toEqual({ layout: 'as-is', source: 'picked' });
    });

    it('delivers a forced layout that is still mostly blank without asking again', async () => {
      const result = await convert('termThenDefinitionParagraphs', {
        'rescue-rule': 'labels',
      });
      expect(result.blankBackCount).toBe(result.cardCount);
      expect(result.wordLayout).toEqual({ layout: 'labels', source: 'picked' });
    });
  });

  describe('lettered options and cloze stay as the automatic pass leaves them', () => {
    it.each<WordLayout>([
      'letteredOptions',
      'letteredOptionsWithAnswerLine',
      'questionThenOptionParagraphs',
      'speakerDialogue',
      'worksheetWithBlankAnswerLines',
      'clozeAnswers',
    ])('%s is unchanged by every forced layout', async (layout) => {
      const today = await convert(layout);
      for (const rule of ['next-line', 'labels', 'line-break']) {
        const forced = await convert(layout, { 'rescue-rule': rule });
        expect(forced.faces).toEqual(today.faces);
      }
    });
  });
});
