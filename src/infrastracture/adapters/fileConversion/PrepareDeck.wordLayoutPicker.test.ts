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
  buildDocx,
  docxParagraph,
  docxRun,
} from '../../../test/fakes/buildDocx';
import {
  GLOSSARY_NOTE,
  INTRO_PARAGRAPH,
  LINK_AND_TIME,
  QUESTION_ANSWER_PAIRS,
  STRAY_PARAGRAPH,
  TERM_DEFINITION_PAIRS,
  termDefinitionLinesDocx,
  wordLayouts,
  type TermDefinitionSeparator,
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
    layout: WordLayout | Buffer,
    options: Record<string, string> = {},
    cardLimit?: number
  ) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const name = Buffer.isBuffer(layout) ? 'notes.docx' : `${layout}.docx`;
    const contents = Buffer.isBuffer(layout) ? layout : wordLayouts[layout]();
    const result = await PrepareDeck({
      name,
      files: [{ name, contents }],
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
    layout: WordLayout | Buffer,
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

    it.each<WordLayout>([
      'questionThenAnswerParagraphs',
      'singleLetterMarkers',
      'questionAndAnswerWordLines',
      'questionAndAnswerInOneParagraph',
    ])('never asks about %s, which converts fine', async (layout) => {
      const result = await convert(layout, { 'ask-word-layout': 'true' });
      expect(result.cardCount).toBe(QUESTION_ANSWER_PAIRS.length);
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

  describe('pairing in twos when one paragraph is left over', () => {
    const twoPairs = () =>
      QUESTION_ANSWER_PAIRS.slice(0, 2).map(([question, answer]) => [
        toggle(question),
        `<p>${answer}</p>`,
      ]);

    it('leaves an introduction on its own card when that lines the questions up', async () => {
      const { faces } = await convert('introThenTwoQuestionPairs', {
        'rescue-rule': 'next-line',
      });
      expect(faces).toEqual([[toggle(INTRO_PARAGRAPH), ''], ...twoPairs()]);
    });

    it('keeps a trailing stray paragraph on its own card', async () => {
      const { faces } = await convert('twoQuestionPairsThenStray', {
        'rescue-rule': 'next-line',
      });
      expect(faces).toEqual([...twoPairs(), [toggle(STRAY_PARAGRAPH), '']]);
    });

    it('pairs from the first paragraph when no front asks anything', async () => {
      const { faces } = await convert('introThenTermPairs', {
        'rescue-rule': 'next-line',
      });
      expect(faces).toEqual([
        [toggle(INTRO_PARAGRAPH), `<p>${TERM_DEFINITION_PAIRS[0][0]}</p>`],
        [
          toggle(TERM_DEFINITION_PAIRS[0][1]),
          `<p>${TERM_DEFINITION_PAIRS[1][0]}</p>`,
        ],
        [
          toggle(TERM_DEFINITION_PAIRS[1][1]),
          `<p>${TERM_DEFINITION_PAIRS[2][0]}</p>`,
        ],
        [toggle(TERM_DEFINITION_PAIRS[2][1]), ''],
      ]);
    });

    it('offers the same alignment the forced conversion builds', async () => {
      const choice = await askFor('introThenTwoQuestionPairs');
      const offer = choice.offers.find((entry) => entry.layout === 'next-line');
      const forced = await convert('introThenTwoQuestionPairs', {
        'rescue-rule': 'next-line',
      });
      expect(offer?.cards).toBe(forced.cardCount);
      expect(offer?.sample).toEqual({
        front: QUESTION_ANSWER_PAIRS[0][0],
        back: QUESTION_ANSWER_PAIRS[0][1],
      });
    });
  });

  describe('term and definition on one line', () => {
    const picked = { 'rescue-rule': 'term-definition' };

    it.each<TermDefinitionSeparator | 'tab'>([
      'hyphen',
      'enDash',
      'emDash',
      'colon',
      'fullWidthColon',
      'fullWidthColonNoSpace',
      'tab',
    ])(
      'offers a glossary split by %s and builds what it offered',
      async (separator) => {
        const glossary = termDefinitionLinesDocx(separator);
        const today = await convert(glossary);
        expect(today.blankBackCount).toBe(today.cardCount);

        const choice = await askFor(glossary);
        const offer = choice.offers.find(
          (entry) => entry.layout === 'term-definition'
        );
        expect(offer).toEqual({
          layout: 'term-definition',
          cards: 3,
          filled: 3,
          sample: { front: 'Frontal bone', back: 'Forms the forehead' },
        });
        expect(choice.best).toBe('term-definition');

        const forced = await convert(glossary, picked);
        expect(forced.cardCount).toBe(offer?.cards);
        expect(forced.faces[0]).toEqual(termCards()[0]);
        expect(forced.faces).toEqual(termCards());
        expect(forced.wordLayout).toEqual({
          layout: 'term-definition',
          source: 'picked',
        });
      }
    );

    it('uses the separator most lines share and keeps a line without it', async () => {
      const { faces, blankBackCount } = await convert(
        'termDashesWithOneColonLine',
        picked
      );
      expect(faces).toEqual([
        ...termCards(),
        [toggle(GLOSSARY_NOTE), ''],
        [toggle('Femur'), '<p>The thigh bone: the longest</p>'],
      ]);
      expect(blankBackCount).toBe(0);
    });

    it('never splits a link or a time', async () => {
      const { faces } = await convert('termColonWithLinkAndTime', picked);
      expect(faces).toEqual([
        [toggle('Lab opens'), '<p>10:30 on Mondays</p>'],
        [toggle('Atlas'), '<p>https://example.org/atlas</p>'],
        [toggle('Frontal bone'), '<p>Forms the forehead</p>'],
        [toggle(LINK_AND_TIME), ''],
      ]);
    });

    it('keeps formatting and images on the side they were written', async () => {
      const { faces } = await convert(
        'termDashWithFormattingAndImages',
        picked
      );
      expect(faces[0]).toEqual([
        toggle('<strong>Frontal bone</strong>'),
        '<p>Forms the <strong>forehead</strong></p>',
      ]);
      expect(faces[1][0]).toBe(toggle('Biceps brachii'));
      expect(faces[1][1]).toMatch(/<p>Flexes the elbow <img [^>]+><\/p>/);
      expect(faces[2][0]).toMatch(/<div class="toggle"><img [^>]+><\/div>/);
      expect(faces[2][1]).toBe('<p>Phrenic nerve</p>');
    });

    it.each<WordLayout>(['customLabelInOneParagraph', 'customLabelLines'])(
      'is not offered when labels fit %s',
      async (layout) => {
        const choice = await askFor(layout);
        expect(choice.offers.map((offer) => offer.layout)).not.toContain(
          'term-definition'
        );
        expect(choice.best).toBe('labels');
      }
    );

    it('treats a saved term and definition layout as a miss when labels fit', async () => {
      const choice = await askFor('customLabelLines', {
        'word-layout': 'term-definition',
      });
      expect(choice.savedLayout).toBe('term-definition');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'next-line',
        'labels',
      ]);
      expect(choice.best).toBe('labels');
    });

    it('still builds a picked term and definition layout when labels fit', async () => {
      const { faces, wordLayout } = await convert('customLabelLines', {
        ...picked,
        'ask-word-layout': 'true',
      });
      expect(faces[0]).toEqual([toggle('Term'), '<p>Frontal bone</p>']);
      expect(wordLayout).toEqual({
        layout: 'term-definition',
        source: 'picked',
      });
    });

    it('is not offered when exactly half the lines split', async () => {
      const halfSplit = buildDocx({
        body: [
          'Frontal bone - Forms the forehead',
          'Biceps brachii',
          'Phrenic nerve - Supplies the diaphragm',
          'Femur',
        ]
          .map((line) => docxParagraph(docxRun(line)))
          .join(''),
      });
      const forced = await convert(halfSplit, picked);
      expect(forced.blankBackCount).toBe(2);
      const choice = await askFor(halfSplit);
      expect(choice.offers.map((offer) => offer.layout)).not.toContain(
        'term-definition'
      );
    });

    describe('with one-word terms before a colon', () => {
      const ONE_WORD_TERMS: readonly (readonly [string, string])[] = [
        ['Osmosis', 'water moving across a membrane'],
        ['Diffusion', 'particles spreading out'],
        ['Mitosis', 'one cell dividing into two'],
        ['Endocytosis', 'the cell engulfs material'],
      ];
      const oneWordGlossary = () =>
        buildDocx({
          body: ONE_WORD_TERMS.map(([term, definition]) =>
            docxParagraph(docxRun(`${term}: ${definition}`))
          ).join(''),
        });
      const oneWordCards = () =>
        ONE_WORD_TERMS.map(([term, definition]) => [
          toggle(term),
          `<p>${definition}</p>`,
        ]);

      it('leaves the document as it is when labels are picked', async () => {
        const today = await convert(oneWordGlossary());
        const forced = await convert(oneWordGlossary(), {
          'rescue-rule': 'labels',
        });
        expect(forced.faces).toEqual(today.faces);
      });

      it('offers term and definition as the best layout', async () => {
        const choice = await askFor(oneWordGlossary());
        expect(choice.offers.map((offer) => offer.layout)).not.toContain(
          'labels'
        );
        expect(
          choice.offers.find((offer) => offer.layout === 'term-definition')
        ).toEqual({
          layout: 'term-definition',
          cards: 4,
          filled: 4,
          sample: { front: 'Osmosis', back: 'water moving across a membrane' },
        });
        expect(choice.best).toBe('term-definition');
      });

      it('ships a saved term and definition layout without asking', async () => {
        const { faces, blankBackCount, wordLayout } = await convert(
          oneWordGlossary(),
          { 'ask-word-layout': 'true', 'word-layout': 'term-definition' }
        );
        expect(faces).toEqual(oneWordCards());
        expect(blankBackCount).toBe(0);
        expect(wordLayout).toEqual({
          layout: 'term-definition',
          source: 'saved',
        });
      });

      it('builds a picked term and definition layout when Claude is on but not allowed', async () => {
        const { faces, blankBackCount, wordLayout } = await convert(
          oneWordGlossary(),
          { 'claude-ai-flashcards': 'true', 'rescue-rule': 'term-definition' },
          100
        );
        expect(faces).toEqual(oneWordCards());
        expect(blankBackCount).toBe(0);
        expect(wordLayout).toEqual({
          layout: 'term-definition',
          source: 'picked',
        });
      });

      it('asks again when the saved layout is labels', async () => {
        const choice = await askFor(oneWordGlossary(), {
          'word-layout': 'labels',
        });
        expect(choice.savedLayout).toBe('labels');
        expect(choice.best).toBe('term-definition');
      });
    });

    it('asks with a saved term and definition layout named when it does not fit', async () => {
      const choice = await askFor('termLineBreakDefinition', {
        'word-layout': 'term-definition',
      });
      expect(choice.savedLayout).toBe('term-definition');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'line-break',
      ]);
    });

    it.each<[string, string]>([
      [
        '200 000 tabs before a letter',
        `<w:r>${'<w:tab/>'.repeat(200_000)}</w:r>${docxRun('A')}`,
      ],
      ['200 000 spaced hyphens', docxRun(' - '.repeat(200_000))],
      ['200 000 colons and spaces', docxRun(': '.repeat(200_000))],
      ['200 000 full-width colons', docxRun('：'.repeat(200_000))],
    ])(
      'measures a paragraph of %s in linear time',
      async (_label, runs) => {
        const document = buildDocx({
          body: docxParagraph(runs) + docxParagraph(docxRun('Frontal bone')),
        });
        const choice = await askFor(document);
        expect(choice.cardCount).toBe(2);
      },
      5_000
    );

    it('is not offered to a document without a separator', async () => {
      const choice = await askFor('termLineBreakDefinition');
      expect(choice.offers.map((offer) => offer.layout)).toEqual([
        'line-break',
      ]);
    });

    it.each<[string, Buffer]>([
      [
        'a heading',
        buildDocx({
          body:
            docxParagraph(docxRun('Bones'), { style: 'Heading1' }) +
            TERM_DEFINITION_PAIRS.map(([term, def]) =>
              docxParagraph(docxRun(`${term} - ${def}`))
            ).join(''),
        }),
      ],
      [
        'a cloze deletion',
        buildDocx({
          body: TERM_DEFINITION_PAIRS.map(([term, def]) =>
            docxParagraph(docxRun(`${term} - {{c1::${def}}}`))
          ).join(''),
        }),
      ],
      [
        'a blank fill-in line',
        buildDocx({
          body: TERM_DEFINITION_PAIRS.map(([term]) =>
            docxParagraph(docxRun(`${term} - ______`))
          ).join(''),
        }),
      ],
    ])('leaves a document with %s as it is', async (_label, document) => {
      const today = await convert(document);
      const forced = await convert(document, picked);
      expect(forced.faces).toEqual(today.faces);
    });
  });

  describe('guards', () => {
    it('never treats an unknown saved value as a layout', async () => {
      const choice = await askFor('termLineBreakDefinition', {
        'word-layout': 'heading',
      });
      expect(choice.savedLayout).toBeNull();
    });

    it('builds a picked layout without asking again, even with the question sent', async () => {
      const result = await convert('termThenDefinitionParagraphs', {
        'rescue-rule': 'labels',
        'ask-word-layout': 'true',
      });
      expect(result.blankBackCount).toBe(result.cardCount);
      expect(result.wordLayout).toEqual({ layout: 'labels', source: 'picked' });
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
      for (const rule of [
        'next-line',
        'labels',
        'line-break',
        'term-definition',
      ]) {
        const forced = await convert(layout, { 'rescue-rule': rule });
        expect(forced.faces).toEqual(today.faces);
      }
    });
  });
});
