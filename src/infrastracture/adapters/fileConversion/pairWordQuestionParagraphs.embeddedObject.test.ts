import {
  forceWordLayout,
  pairWordQuestionParagraphs,
} from './pairWordQuestionParagraphs';

const OTHER_PAIRS: [string, string][] = [
  ['Which bone forms the forehead?', 'The frontal bone'],
  ['Which muscle flexes the elbow?', 'The biceps brachii'],
];

function paragraphs(lines: string[]): string {
  return lines.map((line) => `<p>${line}</p>`).join('');
}

function toggles(pairs: [string, string][]): string {
  return pairs
    .map(
      ([question, answer]) =>
        `<details><summary>${question}</summary><p>${answer}</p></details>`
    )
    .join('');
}

describe('a line-break answer that is only an embedded object', () => {
  const ANSWERS: [string, string][] = [
    ['an object inside a span', '<span><object data="f.pdf"></object></span>'],
    [
      'an object inside a link',
      '<a href="x"><object data="f.pdf"></object></a>',
    ],
  ];
  const PAIRERS: [string, (html: string) => string][] = [
    ['the automatic pass', pairWordQuestionParagraphs],
    ['the line-break layout', (html) => forceWordLayout(html, 'line-break')],
  ];
  const CASES = ANSWERS.flatMap(([label, answer]) =>
    PAIRERS.map(([pairer, pair]) => [label, pairer, answer, pair] as const)
  );

  it.each(CASES)(
    'keeps %s as the back with %s',
    (_label, _pairer, answer, pair) => {
      const html = `<p>Which organelle makes energy?<br>${answer}</p>${paragraphs(
        OTHER_PAIRS.map(([question, back]) => `${question}<br>${back}`)
      )}`;
      expect(pair(html)).toBe(
        `<details><summary>Which organelle makes energy?</summary><p>${answer}</p></details>${toggles(OTHER_PAIRS)}`
      );
    }
  );
});
