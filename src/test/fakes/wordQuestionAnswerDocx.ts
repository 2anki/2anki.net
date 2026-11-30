import {
  buildDocx,
  docxImageRun,
  docxLineBreak,
  docxParagraph,
  docxRun,
  docxTab,
  docxTable,
} from './buildDocx';

export const QUESTION_ANSWER_PAIRS: readonly (readonly [string, string])[] = [
  ['Which bone forms the forehead?', 'The frontal bone'],
  ['Which muscle flexes the elbow?', 'The biceps brachii'],
  ['Which nerve supplies the diaphragm?', 'The phrenic nerve'],
];

const NUMBERED_LIST = '2';
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function plain(text: string): string {
  return docxParagraph(docxRun(text));
}

function bold(text: string): string {
  return docxParagraph(docxRun(text, { bold: true }));
}

function numbered(content: string, level = 0): string {
  return docxParagraph(content, { listId: NUMBERED_LIST, level });
}

function heading(text: string): string {
  return docxParagraph(docxRun(text), { style: 'Heading1' });
}

function imageParagraph(id: string): string {
  return docxParagraph(docxImageRun(id));
}

function pairs(
  render: (question: string, answer: string, index: number) => string,
  count = QUESTION_ANSWER_PAIRS.length
): string {
  return QUESTION_ANSWER_PAIRS.slice(0, count)
    .map(([question, answer], index) => render(question, answer, index + 1))
    .join('');
}

function imageIds(): string[] {
  return QUESTION_ANSWER_PAIRS.map((_pair, index) => `img${index + 1}`);
}

function withImages(body: string): Buffer {
  return buildDocx({
    body,
    images: imageIds().map((id, index) => ({
      id,
      bytes: new Uint8Array([...PNG_BYTES, index + 1]),
    })),
  });
}

export const LABELLED_ANSWER_PAIRS: readonly (readonly [string, string])[] = [
  ['What size is a sheet of paper in the A series?', 'A4: 210 by 297 mm'],
  [
    'Where does the oxygen in photosynthesis come from?',
    'O2: made in the light reactions',
  ],
  ['What carries a reflex?', 'R1: the reflex arc'],
];

export const TERM_DEFINITION_PAIRS: readonly (readonly [string, string])[] = [
  ['Frontal bone', 'Forms the forehead'],
  ['Biceps brachii', 'Flexes the elbow'],
  ['Phrenic nerve', 'Supplies the diaphragm'],
];

function terms(
  render: (term: string, definition: string, index: number) => string
): string {
  return TERM_DEFINITION_PAIRS.map(([term, definition], index) =>
    render(term, definition, index + 1)
  ).join('');
}

export function longTermDefinitionDocx(pairCount: number): Buffer {
  const body = Array.from({ length: pairCount }, (_unused, index) => {
    const [term, definition] =
      TERM_DEFINITION_PAIRS[index % TERM_DEFINITION_PAIRS.length];
    return plain(`${term} ${index + 1}`) + plain(`${definition} ${index + 1}`);
  }).join('');
  return buildDocx({ body });
}

export function lineBreakTermsDocx(pairCount: number): Buffer {
  const body = Array.from({ length: pairCount }, (_unused, index) =>
    docxParagraph(
      docxRun(`Term ${index + 1}`) +
        docxLineBreak() +
        docxRun(`Definition ${index + 1}`)
    )
  ).join('');
  return buildDocx({ body });
}

export function dashTermsDocx(pairCount: number): Buffer {
  const body = Array.from({ length: pairCount }, (_unused, index) =>
    plain(`Term ${index + 1} - Definition ${index + 1}`)
  ).join('');
  return buildDocx({ body });
}

export const TERM_DEFINITION_SEPARATORS = {
  hyphen: ' - ',
  enDash: ' – ',
  emDash: ' — ',
  colon: ': ',
  fullWidthColon: '： ',
  fullWidthColonNoSpace: '：',
} as const;

export type TermDefinitionSeparator = keyof typeof TERM_DEFINITION_SEPARATORS;

export function termDefinitionLinesDocx(
  separator: TermDefinitionSeparator | 'tab'
): Buffer {
  return buildDocx({
    body: terms((term, def) =>
      separator === 'tab'
        ? docxParagraph(docxRun(term) + docxTab() + docxRun(def))
        : plain(`${term}${TERM_DEFINITION_SEPARATORS[separator]}${def}`)
    ),
  });
}

export const GLOSSARY_NOTE = 'Reading: chapter 4';
export const LINK_AND_TIME = 'https://example.org/notes at 10:30';

export const INTRO_PARAGRAPH = 'These are my anatomy notes for the first term.';
export const TRAILING_QUESTION = 'Which bone is the kneecap?';
export const STRAY_PARAGRAPH = 'See the atlas for a drawing.';

export const wordLayouts = {
  introThenTwoQuestionPairs: () =>
    buildDocx({
      body: plain(INTRO_PARAGRAPH) + pairs((q, a) => plain(q) + plain(a), 2),
    }),
  twoQuestionPairsThenStray: () =>
    buildDocx({
      body: pairs((q, a) => plain(q) + plain(a), 2) + plain(STRAY_PARAGRAPH),
    }),
  introThenTermPairs: () =>
    buildDocx({
      body:
        plain(INTRO_PARAGRAPH) + terms((term, def) => plain(term) + plain(def)),
    }),
  termThenDefinitionParagraphs: () =>
    buildDocx({ body: terms((term, def) => plain(term) + plain(def)) }),
  numberedTermThenDefinition: () =>
    buildDocx({
      body: terms((term, def) => numbered(docxRun(term)) + plain(def)),
    }),
  customLabelLines: () =>
    buildDocx({
      body: terms(
        (term, def) => plain(`Term: ${term}`) + plain(`Meaning: ${def}`)
      ),
    }),
  customLabelInOneParagraph: () =>
    buildDocx({
      body: terms((term, def) => plain(`Term: ${term} Meaning: ${def}`)),
    }),
  termLineBreakDefinition: () =>
    buildDocx({
      body: terms((term, def) =>
        docxParagraph(docxRun(term) + docxLineBreak() + docxRun(def))
      ),
    }),
  termDashDefinition: () => termDefinitionLinesDocx('hyphen'),
  termDashesWithOneColonLine: () =>
    buildDocx({
      body:
        terms((term, def) => plain(`${term} - ${def}`)) +
        plain(GLOSSARY_NOTE) +
        plain('Femur - The thigh bone: the longest'),
    }),
  termColonWithLinkAndTime: () =>
    buildDocx({
      body: [
        'Lab opens: 10:30 on Mondays',
        'Atlas: https://example.org/atlas',
        'Frontal bone: Forms the forehead',
      ]
        .map(plain)
        .concat(plain(LINK_AND_TIME))
        .join(''),
    }),
  termDashWithFormattingAndImages: () =>
    withImages(
      docxParagraph(
        docxRun('Frontal bone', { bold: true }) +
          docxRun(' - Forms the ') +
          docxRun('forehead', { bold: true })
      ) +
        docxParagraph(
          docxRun('Biceps brachii - Flexes the elbow ') + docxImageRun('img1')
        ) +
        docxParagraph(docxImageRun('img2') + docxRun(' - Phrenic nerve'))
    ),
  questionThenAnswerParagraphs: () =>
    buildDocx({ body: pairs((q, a) => plain(q) + plain(a)) }),
  introAndTrailingUnpairedQuestion: () =>
    buildDocx({
      body:
        plain(INTRO_PARAGRAPH) +
        pairs((q, a) => plain(q) + plain(a)) +
        plain(TRAILING_QUESTION),
    }),
  strayParagraphBetweenPairs: () =>
    buildDocx({
      body: pairs(
        (q, a, i) =>
          plain(q) + plain(a) + (i === 1 ? plain(STRAY_PARAGRAPH) : '')
      ),
    }),
  clozeAnswers: () =>
    buildDocx({
      body: pairs((q, a) => plain(q) + plain(`{{c1::${a}}} is right`)),
    }),
  letteredOptions: () =>
    buildDocx({
      body: pairs(
        (q) =>
          plain(q) +
          plain('A: Occipital') +
          plain('B: Frontal') +
          plain('C: Parietal')
      ),
    }),
  letteredOptionsWithAnswerLine: () =>
    buildDocx({
      body: pairs(
        (q) =>
          plain(q) +
          plain('A: Occipital') +
          plain('B: Frontal') +
          plain('C: Parietal') +
          plain('Answer: B')
      ),
    }),
  letterAndDigitAnswers: () =>
    buildDocx({
      body: LABELLED_ANSWER_PAIRS.map(([q, a]) => plain(q) + plain(a)).join(''),
    }),
  speakerDialogue: () =>
    buildDocx({
      body: [
        'A: How was the anatomy exam?',
        'B: Hard, the skull questions were long.',
        'A: Did you study the frontal bone?',
        'B: Only the night before.',
        'A: Will you retake it?',
        'B: In the spring.',
      ]
        .map(plain)
        .join(''),
    }),
  titleThenQuestionAnswerParagraphs: () =>
    buildDocx({
      body: bold('Anatomy review') + pairs((q, a) => plain(q) + plain(a)),
    }),
  numberedQuestionThenAnswerParagraph: () =>
    buildDocx({ body: pairs((q, a) => numbered(docxRun(q)) + plain(a)) }),
  questionAndAnswerInOneParagraph: () =>
    buildDocx({ body: pairs((q, a) => plain(`Question: ${q} Answer: ${a}`)) }),
  questionAndAnswerWordLines: () =>
    buildDocx({
      body: pairs((q, a) => plain(`Question: ${q}`) + plain(`Answer: ${a}`)),
    }),
  numberedLetterMarkerLines: () =>
    buildDocx({
      body: pairs((q, a, i) => plain(`Q${i}: ${q}`) + plain(`A${i}: ${a}`)),
    }),
  numberedWordMarkerLines: () =>
    buildDocx({
      body: pairs(
        (q, a, i) => plain(`Question ${i}: ${q}`) + plain(`Answer ${i}: ${a}`)
      ),
    }),
  lineBreakInParagraph: () =>
    buildDocx({
      body: pairs((q, a) =>
        docxParagraph(docxRun(q) + docxLineBreak() + docxRun(a))
      ),
    }),
  lineBreakInNumberedItem: () =>
    buildDocx({
      body: pairs((q, a) =>
        numbered(docxRun(q) + docxLineBreak() + docxRun(a))
      ),
    }),
  questionThenImageParagraph: () =>
    withImages(pairs((q, _a, i) => plain(q) + imageParagraph(`img${i}`))),
  questionThenAnswerAndImage: () =>
    withImages(
      pairs((q, a, i) => plain(q) + plain(a) + imageParagraph(`img${i}`))
    ),
  questionAnswerParagraphsThenHeadingSection: () =>
    buildDocx({
      body:
        pairs((q, a) => plain(q) + plain(a)) +
        heading('Nerves') +
        plain('The phrenic nerve supplies the diaphragm.'),
    }),
  headingSectionThenQuestionAnswerParagraphs: () =>
    buildDocx({
      body:
        heading('Bones') +
        plain('The skull protects the brain.') +
        pairs((q, a) => plain(q) + plain(a)),
    }),
  proseWithRhetoricalQuestion: () =>
    buildDocx({
      body: [
        'The heart pumps blood through two circuits every minute of the day.',
        'Why does this matter for exercise physiology?',
        'Because cardiac output limits how much oxygen reaches the muscles.',
        'Training raises stroke volume over months of steady practice.',
      ]
        .map(plain)
        .join(''),
    }),
  twoQuestionAnswerParagraphs: () =>
    buildDocx({ body: pairs((q, a) => plain(q) + plain(a), 2) }),
  numberedQuestionsWithoutAnswers: () =>
    buildDocx({ body: pairs((q) => numbered(docxRun(q))) }),
  worksheetWithBlankAnswerLines: () =>
    withImages(
      pairs(
        (q, _a, i) =>
          plain(q) + imageParagraph(`img${i}`) + plain('Answer: ______')
      )
    ),
  questionThenOptionParagraphs: () =>
    buildDocx({
      body: pairs((q) => plain(q) + plain('a) Frontal') + plain('b) Parietal')),
    }),
  multipleChoiceWithAnswerLine: () =>
    buildDocx({
      body: pairs((q) =>
        numbered(
          [
            docxRun(q),
            docxRun('a) Occipital'),
            docxRun('*b) Frontal'),
            docxRun('Answer: b'),
          ].join(docxLineBreak())
        )
      ),
    }),
  twoColumnTable: () =>
    buildDocx({
      body: docxTable(QUESTION_ANSWER_PAIRS.map(([q, a]) => [q, a])),
    }),
  headingThenAnswer: () =>
    buildDocx({ body: pairs((q, a) => heading(q) + plain(a)) }),
  headingThenImage: () =>
    withImages(pairs((q, _a, i) => heading(q) + imageParagraph(`img${i}`))),
  singleLetterMarkers: () =>
    buildDocx({
      body: pairs((q, a) => plain(`Q: ${q}`) + plain(`A: ${a}`)),
    }),
  nestedSubItemAnswer: () =>
    buildDocx({
      body: pairs((q, a) => numbered(docxRun(q)) + numbered(docxRun(a), 1)),
    }),
  boldQuestionThenAnswer: () =>
    buildDocx({ body: pairs((q, a) => bold(q) + plain(a)) }),
};

export type WordLayout = keyof typeof wordLayouts;
