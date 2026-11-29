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
  wordLayouts,
  type WordLayout,
} from '../../../test/fakes/wordQuestionAnswerDocx';

const IMAGE = '<img src="[0-9a-f]+\\.png">';

function imageBack(before = ''): RegExp {
  return new RegExp(
    `^<html><head></head><body>${before}<p>${IMAGE}</p></body></html>$`
  );
}

function toggle(front: string): string {
  return `<div class='toggle'>${front}</div>`;
}

function expectedToggleCards(): [string, string][] {
  return QUESTION_ANSWER_PAIRS.map(([question, answer]) => [
    toggle(question),
    `<p>${answer}</p>`,
  ]);
}

describe('PrepareDeck: Word question and answer paragraphs', () => {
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
    options: Record<string, string> = {}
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
      noLimits: true,
      workspace,
    });
    const cards = result?.deck.flatMap((deck) => deck.cards) ?? [];
    return {
      faces: cards.map((card) => [card.name, card.back]),
      cards,
      blankBackCount: result?.blankBackCount ?? 0,
    };
  }

  describe('layouts that used to give every card an empty back', () => {
    it.each<WordLayout>([
      'questionThenAnswerParagraphs',
      'numberedQuestionThenAnswerParagraph',
      'questionAndAnswerInOneParagraph',
      'questionAndAnswerWordLines',
      'numberedLetterMarkerLines',
      'numberedWordMarkerLines',
    ])('%s pairs each question with its answer', async (layout) => {
      const { faces, blankBackCount } = await convert(layout);
      expect(faces).toEqual(expectedToggleCards());
      expect(blankBackCount).toBe(0);
    });

    it.each<WordLayout>(['lineBreakInParagraph', 'lineBreakInNumberedItem'])(
      '%s splits the question from the answer at the line break',
      async (layout) => {
        const { faces, blankBackCount } = await convert(layout);
        expect(faces).toEqual(expectedToggleCards());
        expect(blankBackCount).toBe(0);
      }
    );

    it('pairs the questions with cloze off too', async () => {
      const { faces } = await convert('questionThenAnswerParagraphs', {
        cloze: 'false',
      });
      expect(faces).toEqual(expectedToggleCards());
    });

    it('pairs a Word file that arrives inside a zip', async () => {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      const result = await PrepareDeck({
        name: 'export.zip',
        files: [
          {
            name: 'export/notes.docx',
            contents: wordLayouts.questionThenAnswerParagraphs(),
          },
        ],
        settings: new CardOption(CardOption.LoadDefaultOptions()),
        noLimits: true,
        workspace,
      });
      const faces = (result?.deck ?? [])
        .flatMap((deck) => deck.cards)
        .map((card) => [card.name, card.back]);
      expect(faces).toEqual(expectedToggleCards());
    });

    it('keeps a title paragraph off the cards', async () => {
      const { faces } = await convert('titleThenQuestionAnswerParagraphs');
      expect(faces).toEqual(expectedToggleCards());
    });

    it('never turns an answer into a cloze deletion', async () => {
      const { cards } = await convert('questionAndAnswerWordLines');
      for (const card of cards) {
        expect(`${card.name}${card.back}`).not.toContain('{{c');
      }
    });
  });

  describe('images in the answer', () => {
    it('puts an image paragraph on the back', async () => {
      const { faces } = await convert('questionThenImageParagraph');
      expect(faces.map(([front]) => front)).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question]) => toggle(question))
      );
      for (const [, back] of faces) {
        expect(back).toMatch(imageBack());
      }
    });

    it('keeps the answer text and the image together on the back', async () => {
      const { faces } = await convert('questionThenAnswerAndImage');
      expect(faces).toHaveLength(QUESTION_ANSWER_PAIRS.length);
      faces.forEach(([front, back], index) => {
        const [question, answer] = QUESTION_ANSWER_PAIRS[index];
        expect(front).toBe(toggle(question));
        expect(back).toMatch(imageBack(`<p>${answer}</p>`));
      });
    });
  });

  describe('documents the pairing leaves as they were', () => {
    it('leaves a document with a heading section to the heading rule', async () => {
      const { faces } = await convert(
        'questionAnswerParagraphsThenHeadingSection'
      );
      expect(faces).toEqual([
        [toggle('Nerves'), '<p>The phrenic nerve supplies the diaphragm.</p>'],
      ]);
    });

    it('leaves paragraphs under a heading in the heading section', async () => {
      const { faces } = await convert(
        'headingSectionThenQuestionAnswerParagraphs'
      );
      expect(faces).toEqual(
        ['The skull protects the brain.', ...QUESTION_ANSWER_PAIRS.flat()].map(
          (line, index) => [toggle(`Bones — ${index + 1}/7`), line]
        )
      );
    });

    it('does not pair prose with a single rhetorical question', async () => {
      const { faces } = await convert('proseWithRhetoricalQuestion');
      expect(faces).toEqual([
        [
          'The heart pumps blood through two circuits every minute of the day.',
          '',
        ],
        ['Why does this matter for exercise physiology?', ''],
        [
          'Because cardiac output limits how much oxygen reaches the muscles.',
          '',
        ],
        ['Training raises stroke volume over months of steady practice.', ''],
      ]);
    });

    it('does not pair a document with fewer than three questions', async () => {
      const { faces } = await convert('twoQuestionAnswerParagraphs');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.slice(0, 2)
          .flat()
          .map((line) => [line, ''])
      );
    });

    it('leaves a list of questions with no answers as it is', async () => {
      const { faces } = await convert('numberedQuestionsWithoutAnswers');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question]) => [question, ''])
      );
    });

    it('leaves a worksheet with blank answer lines as it is', async () => {
      const { faces } = await convert('worksheetWithBlankAnswerLines');
      expect(faces).toHaveLength(9);
      expect(faces.every(([, back]) => back === '')).toBe(true);
      expect(
        faces.filter(([front]) => front === 'Answer: ______')
      ).toHaveLength(3);
    });

    it('does not take answer options for an answer', async () => {
      const { faces } = await convert('questionThenOptionParagraphs');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.flatMap(([question]) => [
          [question, ''],
          ['a) Frontal', ''],
          ['b) Parietal', ''],
        ])
      );
    });

    it('keeps a multiple choice item with an Answer line as multiple choice', async () => {
      const { faces } = await convert('multipleChoiceWithAnswerLine');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question]) => [
          toggle(
            `${question}<br><ul><li>a) Occipital</li><li>b) Frontal</li><li>Answer: b</li></ul>`
          ),
          '<strong>b) Frontal</strong>',
        ])
      );
    });

    it('leaves overlapping cloze decks to the overlapping cloze rule', async () => {
      const { faces } = await convert('questionThenAnswerParagraphs', {
        'overlapping-cloze': 'show-all',
      });
      expect(faces).toHaveLength(6);
      expect(faces[0][0]).toContain('{{c1::Which bone forms the forehead?}}');
    });
  });

  describe('layouts that already worked', () => {
    it('keeps a two-column table', async () => {
      const { faces } = await convert('twoColumnTable');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question, answer]) => [
          `<p>${question}</p>`,
          `<p>${answer}</p>`,
        ])
      );
    });

    it('keeps a heading with the answer below', async () => {
      const { faces } = await convert('headingThenAnswer');
      expect(faces).toEqual(expectedToggleCards());
    });

    it('keeps a heading with an image below', async () => {
      const { faces } = await convert('headingThenImage');
      expect(faces.map(([front]) => front)).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question]) => toggle(question))
      );
      for (const [, back] of faces) {
        expect(back).toMatch(imageBack());
      }
    });

    it('keeps single-letter Q: and A: markers', async () => {
      const { faces } = await convert('singleLetterMarkers');
      expect(faces).toEqual(QUESTION_ANSWER_PAIRS.map((pair) => [...pair]));
    });

    it('keeps a nested sub-item as the answer', async () => {
      const { faces } = await convert('nestedSubItemAnswer');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question, answer]) => [
          question,
          `<li>${answer}</li>`,
        ])
      );
    });

    it('keeps a bold question with a normal answer', async () => {
      const { faces } = await convert('boldQuestionThenAnswer');
      expect(faces).toEqual(
        QUESTION_ANSWER_PAIRS.map(([question, answer]) => [
          `<strong>${question}</strong>`,
          answer,
        ])
      );
    });
  });
});
