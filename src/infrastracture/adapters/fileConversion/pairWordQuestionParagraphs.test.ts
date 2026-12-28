import {
  MIN_PAIRED_SHARE,
  MIN_QUESTION_ANSWER_PAIRS,
  MIN_QUESTION_SHARE,
  forceWordLayout,
  pairWordQuestionParagraphs,
} from './pairWordQuestionParagraphs';

describe('forceWordLayout on a template', () => {
  it('keeps the wrappers inside a template root as main did', () => {
    expect(
      forceWordLayout(
        '<p>a</p><template>Term: def<sup></sup></template>',
        'term-definition'
      )
    ).toContain('<summary>Term<sup></sup></summary><p>def<sup></sup></p>');
  });
});

const PAIRS: [string, string][] = [
  ['Which bone forms the forehead?', 'The frontal bone'],
  ['Which muscle flexes the elbow?', 'The biceps brachii'],
  ['Which nerve supplies the diaphragm?', 'The phrenic nerve'],
];

function paragraphs(lines: string[]): string {
  return lines.map((line) => `<p>${line}</p>`).join('');
}

function unpaired(front: string): string {
  return `<details><summary>${front}</summary></details>`;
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

  it('keeps a title before the first question as its own toggle', () => {
    expect(
      pairWordQuestionParagraphs(
        '<p><strong>Anatomy review</strong></p>' + QUESTION_THEN_ANSWER
      )
    ).toBe(unpaired('<strong>Anatomy review</strong>') + toggles());
  });

  it('keeps an intro, an unanswered question and the footnotes as their own toggles, in order', () => {
    const html =
      '<p>Intro to the notes.</p>' +
      QUESTION_THEN_ANSWER +
      '<p>Which bone is the kneecap?</p>' +
      '<ol><li id="footnote-1"><p>Mostly <a href="#footnote-ref-1">↑</a></p></li></ol>';
    expect(pairWordQuestionParagraphs(html)).toBe(
      unpaired('Intro to the notes.') +
        toggles() +
        unpaired('Which bone is the kneecap?') +
        unpaired('<p>Mostly <a href="#footnote-ref-1">↑</a></p>')
    );
  });

  it('drops only paragraphs with nothing in them', () => {
    const html = '<p></p>' + QUESTION_THEN_ANSWER + '<p> </p>';
    expect(pairWordQuestionParagraphs(html)).toBe(toggles());
  });

  it.each([
    ['the Greek question mark', '\u037e'],
    ['the Arabic question mark', '\u061f'],
    ['the full-width question mark', '？'],
  ])('reads %s as the end of a question', (_label, mark) => {
    const pairs: [string, string][] = PAIRS.map(([q, a]) => [
      q.replace('?', mark),
      a,
    ]);
    expect(pairWordQuestionParagraphs(paragraphs(pairs.flat()))).toBe(
      toggles(pairs)
    );
  });

  it('keeps answers that start with a letter and a digit as written', () => {
    const pairs: [string, string][] = [
      ['What size is a sheet in the A series?', 'A4: 210 by 297 mm'],
      ['Where does the oxygen come from?', 'O2: made in the light reactions'],
      ['What carries a reflex?', 'R1: the reflex arc'],
    ];
    expect(pairWordQuestionParagraphs(paragraphs(pairs.flat()))).toBe(
      toggles(pairs)
    );
  });

  it.each(['Answer 1: ', 'Antwort: ', 'Ответ 2: ', '解答：'])(
    'strips the whole-word marker %j after a question without one',
    (marker) => {
      const html = paragraphs(PAIRS.flatMap(([q, a]) => [q, `${marker}${a}`]));
      expect(pairWordQuestionParagraphs(html)).toBe(toggles());
    }
  );

  it('keeps a letter and digit after a question without a marker, even A1', () => {
    const pairs: [string, string][] = PAIRS.map(([q, a]) => [q, `A1: ${a}`]);
    expect(pairWordQuestionParagraphs(paragraphs(pairs.flat()))).toBe(
      toggles(pairs)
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

  it('pairs six paragraphs of prose with three rhetorical questions, a known limit', () => {
    const prose: [string, string][] = [
      ['Why do we sleep?', 'Nobody fully knows.'],
      ['Why do we dream?', 'That is debated too.'],
      ['Why does it matter?', 'Sleep shapes memory.'],
    ];
    expect(pairWordQuestionParagraphs(paragraphs(prose.flat()))).toBe(
      toggles(prose)
    );
  });

  describe('at the thresholds', () => {
    it('pairs when questions are exactly a quarter of the paragraphs', () => {
      const html = paragraphs(
        PAIRS.flatMap(([q, a]) => [q, a, 'More detail.', 'Even more.'])
      );
      expect(pairWordQuestionParagraphs(html)).toBe(
        PAIRS.map(
          ([q, a]) =>
            `<details><summary>${q}</summary><p>${a}</p><p>More detail.</p><p>Even more.</p></details>`
        ).join('')
      );
    });

    it('pairs when the pairs cover exactly three quarters of the paragraphs', () => {
      const html =
        paragraphs(['Intro one.', 'Intro two.']) + QUESTION_THEN_ANSWER;
      expect(pairWordQuestionParagraphs(html)).toBe(
        unpaired('Intro one.') + unpaired('Intro two.') + toggles()
      );
    });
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
      [
        'cloze deletions in the answers',
        paragraphs(PAIRS.flatMap(([q, a]) => [q, `{{c1::${a}}} is right`])),
      ],
      [
        'inline code, which cloze mode reads as a deletion',
        paragraphs(PAIRS.flatMap(([q, a]) => [q, `<code>${a}</code>`])),
      ],
      [
        'lettered options with a colon',
        paragraphs(
          PAIRS.flatMap(([q]) => [
            q,
            'A: Occipital',
            'B: Frontal',
            'C: Parietal',
          ])
        ),
      ],
      [
        'lettered options and an Answer line',
        paragraphs(
          PAIRS.flatMap(([q]) => [
            q,
            'A: Occipital',
            'B: Frontal',
            'C: Parietal',
            'Answer: B',
          ])
        ),
      ],
      [
        'a single-letter answer label after a question without a marker',
        paragraphs(PAIRS.flatMap(([q, a]) => [q, `A: ${a}`])),
      ],
      [
        'a dialogue with speaker labels',
        paragraphs([
          'A: How was the exam?',
          'B: Hard, the skull questions were long.',
          'A: Did you study the frontal bone?',
          'B: Only the night before.',
          'A: Will you retake it?',
          'B: In the spring.',
        ]),
      ],
      [
        'lettered options after a line break',
        paragraphs(
          PAIRS.map(([q]) => `${q}<br />A: Occipital<br />B: Frontal`)
        ),
      ],
      ['loose text at the top level', `Loose text${QUESTION_THEN_ANSWER}`],
    ])('with %s', (_label, html) => {
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });

    it('when questions are just under a quarter of the paragraphs', () => {
      const html = paragraphs(
        PAIRS.flatMap(([q, a], index) => [
          q,
          a,
          'More detail.',
          'Even more.',
          ...(index === 0 ? ['One more.'] : []),
        ])
      );
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });

    it('when the pairs cover just under three quarters of the paragraphs', () => {
      const html =
        paragraphs(['Intro one.', 'Intro two.', 'Intro three.']) +
        QUESTION_THEN_ANSWER;
      expect(pairWordQuestionParagraphs(html)).toBe(html);
    });
  });
});

describe('a line-break answer that is only media', () => {
  const ANSWERS: [string, string][] = [
    ['an image inside a link', '<a href="x"><img src="f.png"></a>'],
    ['an svg inside a span', '<span><svg></svg></span>'],
    ['a video inside a span', '<span><video src="v.mp4"></video></span>'],
    ['an audio clip inside a span', '<span><audio src="a.mp3"></audio></span>'],
    [
      'an iframe inside a span',
      '<span><iframe src="https://example.com/e"></iframe></span>',
    ],
    ['an image as a direct child', '<img src="f.png">'],
    [
      'a linked image inside a span',
      '<span><a href="x"><img src="f.png"></a></span>',
    ],
    [
      'an embed inside a span inside a link',
      '<a href="x"><span><embed src="e.swf"></span></a>',
    ],
  ];
  const PAIRERS: [string, (html: string) => string][] = [
    ['the automatic pass', pairWordQuestionParagraphs],
    ['the line-break layout', (html) => forceWordLayout(html, 'line-break')],
  ];
  const CASES = ANSWERS.flatMap(([label, answer]) =>
    PAIRERS.map(([pairer, pair]) => [label, pairer, answer, pair] as const)
  );
  const OTHER_PAIRS = PAIRS.slice(0, 2);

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

describe('forceWordLayout with labels', () => {
  const labelled = (question: string, answer: string) =>
    paragraphs(
      PAIRS.flatMap(([q, a]) => [`${question}: ${q}`, `${answer}: ${a}`])
    );

  it.each([
    ['Question:/Answer: lines', labelled('Question', 'Answer')],
    [
      'Question: and Answer: in one paragraph',
      paragraphs(PAIRS.map(([q, a]) => `Question: ${q} Answer: ${a}`)),
    ],
  ])('pairs %s', (_label, html) => {
    expect(forceWordLayout(html, 'labels')).toBe(toggles());
  });

  it('pairs labels past an opening line whose label is used once', () => {
    const html =
      paragraphs(['Topic: anatomy']) + labelled('Question', 'Answer');
    expect(forceWordLayout(html, 'labels')).toBe(
      unpaired('Topic: anatomy') + toggles()
    );
  });

  it.each([
    [
      'a one-word term on every line',
      paragraphs([
        'Osmosis: water moving across a membrane',
        'Diffusion: particles spreading out',
        'Mitosis: one cell dividing into two',
        'Endocytosis: the cell engulfs material',
      ]),
    ],
    [
      'only two labelled questions',
      paragraphs(
        PAIRS.slice(0, 2).flatMap(([q, a]) => [
          `Question: ${q}`,
          `Answer: ${a}`,
        ])
      ),
    ],
    [
      'a question label whose answer label is used once',
      paragraphs([
        ...PAIRS.map(([q]) => `Question: ${q}`),
        'Answer: The frontal bone',
      ]),
    ],
  ])('leaves %s as it is', (_label, html) => {
    expect(forceWordLayout(html, 'labels')).toBe(html);
  });
});
