import {
  MIN_PAIRED_SHARE,
  MIN_QUESTION_ANSWER_PAIRS,
  MIN_QUESTION_SHARE,
  pairWordQuestionParagraphs,
} from './pairWordQuestionParagraphs';

const PAIRS: [string, string][] = [
  ['Which bone forms the forehead?', 'The frontal bone'],
  ['Which muscle flexes the elbow?', 'The biceps brachii'],
  ['Which nerve supplies the diaphragm?', 'The phrenic nerve'],
];

function paragraphs(lines: string[]): string {
  return lines.map((line) => `<p>${line}</p>`).join('');
}

function toggles(pairs: [string, string][] = PAIRS): string {
  return pairs
    .map(
      ([question, answer]) =>
        `<details><summary>${question}</summary><p>${answer}</p></details>`
    )
    .join('');
}

const QUESTION_THEN_ANSWER = paragraphs(PAIRS.flat());

describe('pairWordQuestionParagraphs', () => {
  it('uses the thresholds the docs describe', () => {
    expect({
      MIN_QUESTION_ANSWER_PAIRS,
      MIN_QUESTION_SHARE,
      MIN_PAIRED_SHARE,
    }).toEqual({
      MIN_QUESTION_ANSWER_PAIRS: 3,
      MIN_QUESTION_SHARE: 0.25,
      MIN_PAIRED_SHARE: 0.75,
    });
  });

  it('turns question then answer paragraphs into toggles', () => {
    expect(pairWordQuestionParagraphs(QUESTION_THEN_ANSWER)).toBe(toggles());
  });

  it('keeps the formatting inside a question and an answer', () => {
    const html = paragraphs([
      'Which bone forms the <em>forehead</em>?',
      'The <strong>frontal</strong> bone',
      ...PAIRS.slice(1).flat(),
    ]);
    expect(pairWordQuestionParagraphs(html)).toBe(
      '<details><summary>Which bone forms the <em>forehead</em>?</summary><p>The <strong>frontal</strong> bone</p></details>' +
        toggles(PAIRS.slice(1))
    );
  });

  it('puts every paragraph up to the next question on the back', () => {
    const html = paragraphs([
      PAIRS[0][0],
      'The frontal bone',
      'It also forms the roof of the orbits',
      ...PAIRS.slice(1).flat(),
    ]);
    expect(pairWordQuestionParagraphs(html)).toBe(
      `<details><summary>${PAIRS[0][0]}</summary><p>The frontal bone</p><p>It also forms the roof of the orbits</p></details>` +
        toggles(PAIRS.slice(1))
    );
  });

  it('keeps an answer list as a list on the back', () => {
    const html =
      `<p>${PAIRS[0][0]}</p><ul><li>Frontal</li><li>Squamous part</li></ul>` +
      paragraphs(PAIRS.slice(1).flat());
    expect(pairWordQuestionParagraphs(html)).toBe(
      `<details><summary>${PAIRS[0][0]}</summary><ul><li>Frontal</li><li>Squamous part</li></ul></details>` +
        toggles(PAIRS.slice(1))
    );
  });

  it('leaves a title before the first question where it was', () => {
    expect(
      pairWordQuestionParagraphs(
        '<p><strong>Anatomy review</strong></p>' + QUESTION_THEN_ANSWER
      )
    ).toBe('<p><strong>Anatomy review</strong></p>' + toggles());
  });

  it('leaves the footnotes out of the last answer', () => {
    const notes =
      '<ol><li id="footnote-1"><p>Mostly <a href="#footnote-ref-1">↑</a></p></li></ol>';
    expect(pairWordQuestionParagraphs(QUESTION_THEN_ANSWER + notes)).toBe(
      toggles() + notes
    );
  });

  it('pairs a numbered question with the paragraph after it', () => {
    const html = PAIRS.map(
      ([question, answer]) => `<ol><li>${question}</li></ol><p>${answer}</p>`
    ).join('');
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it.each([
    ['Question: ', 'Answer: '],
    ['question 1 : ', 'answer 1 : '],
    ['Q1: ', 'A1: '],
    ['Frage: ', 'Antwort: '],
    ['Pregunta: ', 'Respuesta: '],
    ['Pergunta: ', 'Resposta: '],
    ['Question : ', 'Réponse : '],
    ['Domanda: ', 'Risposta: '],
    ['Vraag: ', 'Antwoord: '],
    ['Pytanie: ', 'Odpowiedź: '],
    ['Вопрос: ', 'Ответ: '],
    ['問題：', '解答：'],
    ['問1：', '答1：'],
  ])('reads %j and %j on their own lines', (question, answer) => {
    const html = paragraphs(
      PAIRS.flatMap(([q, a]) => [`${question}${q}`, `${answer}${a}`])
    );
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it('reads Question: and Answer: in one paragraph', () => {
    const html = paragraphs(
      PAIRS.map(([q, a]) => `Question: ${q} <strong>Answer:</strong> ${a}`)
    );
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it('reads Question: and Answer: split by a line break in one paragraph', () => {
    const html = paragraphs(
      PAIRS.map(([q, a]) => `Question: ${q}<br />Answer: ${a}`)
    );
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it('keeps an image after Question: and Answer: lines on the back only', () => {
    const html = paragraphs(
      PAIRS.map(
        ([q, a], index) =>
          `Question: ${q}<br />Answer: ${a}<br /><img src="figure${index}.png" />`
      )
    );
    expect(pairWordQuestionParagraphs(html)).toBe(
      PAIRS.map(
        ([q, a], index) =>
          `<details><summary>${q}</summary><p>${a}<br><img src="figure${index}.png"></p></details>`
      ).join('')
    );
  });

  it('splits a paragraph at the line break after its question', () => {
    const html = paragraphs(PAIRS.map(([q, a]) => `${q}<br />${a}`));
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it('keeps the later lines of a line-break answer together', () => {
    const html = paragraphs(
      PAIRS.map(([q, a]) => `${q}<br />${a}<br />Second line`)
    );
    expect(pairWordQuestionParagraphs(html)).toBe(
      PAIRS.map(
        ([q, a]) =>
          `<details><summary>${q}</summary><p>${a}<br>Second line</p></details>`
      ).join('')
    );
  });

  it('puts an image after the line break on the back only', () => {
    const html = paragraphs(
      PAIRS.map(([q], index) => `${q}<br /><img src="figure${index}.png" />`)
    );
    expect(pairWordQuestionParagraphs(html)).toBe(
      PAIRS.map(
        ([q], index) =>
          `<details><summary>${q}</summary><p><img src="figure${index}.png"></p></details>`
      ).join('')
    );
  });

  it('strips an answer marker from the paragraph after a question', () => {
    const html = paragraphs(PAIRS.flatMap(([q, a]) => [q, `Answer: ${a}`]));
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it('introduces no dash into the cards', () => {
    const html = paragraphs(
      PAIRS.map(([q, a]) => `Question 1: ${q} Answer 1: ${a}`)
    );
    expect(pairWordQuestionParagraphs(html)).not.toMatch(/[‐-―−-]/);
  });

  describe('returns the document unchanged', () => {
    it.each([
      [
        'a heading toggle',
        `<details><summary>Bones</summary><p>x</p></details>${QUESTION_THEN_ANSWER}`,
      ],
      [
        'a heading left without content',
        `<h1>Bones</h1>${QUESTION_THEN_ANSWER}`,
      ],
      [
        'a table',
        `<table><tr><td>a</td><td>b</td></tr></table>${QUESTION_THEN_ANSWER}`,
      ],
      ['a quote', `<blockquote>Note</blockquote>${QUESTION_THEN_ANSWER}`],
      [
        'a nested list answer',
        `<ol><li>Why?<ol><li>Because</li></ol></li></ol>${QUESTION_THEN_ANSWER}`,
      ],
      [
        'single-letter markers',
        `${paragraphs(['Q: Why?', 'A: Because'])}${QUESTION_THEN_ANSWER}`,
      ],
      [
        'a term::definition line',
        `${paragraphs(['Osmosis::water moving'])}${QUESTION_THEN_ANSWER}`,
      ],
      [
        'bold questions',
        paragraphs(PAIRS.flatMap(([q, a]) => [`<strong>${q}</strong>`, a])),
      ],
      ['two pairs', paragraphs(PAIRS.slice(0, 2).flat())],
      ['questions with no answers', paragraphs(PAIRS.map(([q]) => q))],
      [
        'a numbered list of questions',
        `<ol>${PAIRS.map(([q]) => `<li>${q}</li>`).join('')}</ol>`,
      ],
      [
        'prose with one question',
        paragraphs([
          'Blood moves in two circuits.',
          'Why does it matter?',
          'Output limits oxygen.',
          'Training raises stroke volume.',
        ]),
      ],
      [
        'answer options after each question',
        paragraphs(PAIRS.flatMap(([q]) => [q, 'a) Frontal', 'b) Parietal'])),
      ],
      [
        'options after a line break',
        paragraphs(PAIRS.map(([q]) => `${q}<br />a) Frontal<br />b) Parietal`)),
      ],
      [
        'blank answer lines',
        paragraphs(PAIRS.flatMap(([q]) => [q, 'Answer: ______'])),
      ],
      [
        'blank lines after a line break',
        paragraphs(PAIRS.map(([q]) => `${q}<br />__________`)),
      ],
      [
        'a marker question with no answer marker',
        paragraphs(PAIRS.flatMap(([q, a]) => [`Question: ${q}`, a])),
      ],
      [
        'a period after the marker',
        paragraphs(
          PAIRS.flatMap(([q, a]) => [
            `Question 1. ${q.replace('?', '')}`,
            `Answer 1. ${a}`,
          ])
        ),
      ],
      [
        'a plural marker word',
        paragraphs(
          PAIRS.flatMap(([q, a]) => [
            `Questions: ${q.replace('?', '')}`,
            `Answers: ${a}`,
          ])
        ),
      ],
      [
        'an image in a one-paragraph Question: and Answer:',
        paragraphs(
          PAIRS.map(
            ([q, a]) => `Question: ${q} Answer: ${a} <img src="f.png" />`
          )
        ),
      ],
      ['loose text at the top level', `Loose text${QUESTION_THEN_ANSWER}`],
    ])('with %s', (_label, html) => {
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });

    it('when questions are under a quarter of the paragraphs', () => {
      const html = paragraphs(
        PAIRS.flatMap(([q, a]) => [
          q,
          a,
          'More detail.',
          'Even more.',
          'Last of all.',
        ])
      );
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });

    it('when the pairs cover under three quarters of the paragraphs', () => {
      const html =
        paragraphs([
          'Intro one.',
          'Intro two.',
          'Intro three.',
          'Intro four.',
          'Intro five.',
          'Intro six.',
          'Intro seven.',
        ]) + QUESTION_THEN_ANSWER;
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });
  });
});
