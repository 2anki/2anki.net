import { findPlainTextQuestionPairs } from './findPlainTextQuestionPairs';

const lines = (...rows: string[]) => rows.join('\n');

describe('findPlainTextQuestionPairs', () => {
  it('pairs Q: and A: lines in any case', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: What is the capital of France?',
          'A: Paris',
          '',
          'q: Who wrote the play?',
          'a: A made-up author'
        )
      )
    ).toEqual([
      { question: ['What is the capital of France?'], answer: ['Paris'] },
      { question: ['Who wrote the play?'], answer: ['A made-up author'] },
    ]);
  });

  it('reads a question written over two lines', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Name the organelle', 'that makes ATP.', 'A: Mitochondrion')
      )
    ).toEqual([
      {
        question: ['Name the organelle', 'that makes ATP.'],
        answer: ['Mitochondrion'],
      },
    ]);
  });

  it('keeps answer lines until a blank line', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Name two noble gases',
          'A: Helium',
          'Neon',
          '',
          'A closing note'
        )
      )
    ).toEqual([
      { question: ['Name two noble gases'], answer: ['Helium', 'Neon'] },
    ]);
  });

  it('accepts a blank line between the question and its A: line', () => {
    expect(findPlainTextQuestionPairs(lines('Q: 2 + 2?', '', 'A: 4'))).toEqual([
      { question: ['2 + 2?'], answer: ['4'] },
    ]);
  });

  it('makes no pair when other text sits between the question and a later A:', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: What is 2 + 2?',
          '',
          'Some unrelated text.',
          '',
          'More text.',
          '',
          'A: 4'
        )
      )
    ).toEqual([]);
  });

  it('ignores a second A: after a blank line and never reopens the answer', () => {
    expect(
      findPlainTextQuestionPairs(lines('Q: Pick a number', 'A: 1', '', 'A: 2'))
    ).toEqual([{ question: ['Pick a number'], answer: ['1'] }]);
  });

  it('drops a Q: with no answer', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: What is osmosis?',
          'Q: What is diffusion?',
          'A: Spreading out'
        )
      )
    ).toEqual([
      { question: ['What is diffusion?'], answer: ['Spreading out'] },
    ]);
  });

  it('drops an A: with nothing after it', () => {
    expect(findPlainTextQuestionPairs(lines('Q: Anything?', 'A:', ''))).toEqual(
      []
    );
  });

  it('closes the answer at a heading between pairs and keeps the heading off both cards', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Zorb shape?',
          'A: Round',
          '# Chapter two',
          'Q: Gax colour?',
          'A: Teal'
        )
      )
    ).toEqual([
      { question: ['Zorb shape?'], answer: ['Round'] },
      { question: ['Gax colour?'], answer: ['Teal'] },
    ]);
  });

  it('closes an answer at a heading directly under A:', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Zorb shape?', 'A: Round', '## Notes', 'Loose line after')
      )
    ).toEqual([{ question: ['Zorb shape?'], answer: ['Round'] }]);
  });

  it('drops a question whose A: comes only after a heading', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Zorb shape?', '## Interlude', 'A: Round')
      )
    ).toEqual([]);
  });

  it.each([
    ['a lone #', '#'],
    ['## with a trailing space', '## '],
  ])('keeps %s line off the card when it sits under Q:', (_label, heading) => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Zorb shape?', heading, 'A: Round', '', 'Q: Flim?', 'A: Film')
      )
    ).toEqual([{ question: ['Flim?'], answer: ['Film'] }]);
  });

  it.each([
    ['a lone #', '#'],
    ['## with a trailing space', '## '],
  ])('keeps %s line off the card when it sits under A:', (_label, heading) => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Zorb shape?', 'A: Round', heading, 'Q: Flim?', 'A: Film')
      )
    ).toEqual([
      { question: ['Zorb shape?'], answer: ['Round'] },
      { question: ['Flim?'], answer: ['Film'] },
    ]);
  });

  it.each([
    [
      'a) and b) options',
      ['Q: Which is a glorp?', 'a) zorb', 'b) gax', 'A: b'],
    ],
    [
      'a: b: c: options',
      ['Q: Which is a glorp?', 'a: zorb', 'b: gax', 'c: flim', 'A: b'],
    ],
    [
      'an A: option before a b) option',
      ['Q: Pick the gax', 'A: zorb', 'b) gax', 'A: b'],
    ],
    [
      'options spread over blank lines with an Answer: key',
      [
        'Q: Capital of Zorbland?',
        '',
        'A: Flimtown',
        '',
        'B: Gaxville',
        '',
        'C: Nimburg',
        '',
        'Answer: B',
      ],
    ],
    [
      'A: B: C: options with no blank lines',
      [
        'Q: Capital of Zorbland?',
        'A: Flimtown',
        'B: Gaxville',
        'C: Nimburg',
        'A: B',
      ],
    ],
    [
      'a blank line between the a: and b: options',
      [
        'Q: Capital of Zorbland?',
        'a: Flimtown',
        '',
        'b: Gaxville',
        'c: Nimburg',
        'A: b',
      ],
    ],
    [
      'option A wrapped onto two lines',
      [
        'Q: Capital of Zorbland?',
        '',
        'A: Flimtown, the old',
        'river town',
        '',
        'B: Gaxville',
        '',
        'Answer: B',
      ],
    ],
    [
      'option A wrapped with no blank lines',
      [
        'Q: Capital of Zorbland?',
        'A: Flimtown, the old',
        'river town',
        'B: Gaxville',
        'C: Nimburg',
        'A: B',
      ],
    ],
    [
      'A) to D) options then A: C',
      ['Q: Pick the flim', 'A) zorb', 'B) gax', 'C) flim', 'D) nob', 'A: C'],
    ],
    [
      'an option run under an answer',
      ['Q: Zorb shape?', 'A: Round', 'a: one guess', 'b: another guess'],
    ],
    ['(a) and (b) options', ['Q: Pick the gax', '(a) zorb', '(b) gax', 'A: b']],
    [
      'a. and b. options, indented',
      ['Q: Pick the gax', '  a. zorb', '  b. gax', 'A: b'],
    ],
  ])(
    'makes no card from %s and keeps the plain pairs around it',
    (_label, multipleChoice) => {
      expect(
        findPlainTextQuestionPairs(
          lines(
            'Q: Nob colour?',
            'A: Grey',
            '',
            ...multipleChoice,
            '',
            'Q: Gax colour?',
            'A: Teal'
          )
        )
      ).toEqual([
        { question: ['Nob colour?'], answer: ['Grey'] },
        { question: ['Gax colour?'], answer: ['Teal'] },
      ]);
    }
  );

  it('keeps a pair whose answer has b) inside a line', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Which part of the zorb rolls?', 'A: Part b) of the shell')
      )
    ).toEqual([
      {
        question: ['Which part of the zorb rolls?'],
        answer: ['Part b) of the shell'],
      },
    ]);
  });

  it('keeps a real answer when a later paragraph starts with B and a new Q: follows', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Zorb shape?',
          'A: Round',
          '',
          'Blorps roll downhill faster than zorbs.',
          'Q: Gax colour?',
          'A: Teal'
        )
      )
    ).toEqual([
      { question: ['Zorb shape?'], answer: ['Round'] },
      { question: ['Gax colour?'], answer: ['Teal'] },
    ]);
  });

  it('reads a lowercase a: answer', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('q: Colour of a gax?', 'a: Teal', 'and a little grey', '')
      )
    ).toEqual([
      { question: ['Colour of a gax?'], answer: ['Teal', 'and a little grey'] },
    ]);
  });

  it('reads a byte order mark and Windows line endings', () => {
    expect(
      findPlainTextQuestionPairs(
        `${String.fromCharCode(0xfeff)}Q: Capital of Spain?\r\nA: Madrid\r\n`
      )
    ).toEqual([{ question: ['Capital of Spain?'], answer: ['Madrid'] }]);
  });

  it('finds no pairs in numbered questions with the answer below', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          '1. What is osmosis?',
          'Water crossing a membrane.',
          '2. What is diffusion?',
          'Particles spreading out.'
        )
      )
    ).toEqual([]);
  });
});
