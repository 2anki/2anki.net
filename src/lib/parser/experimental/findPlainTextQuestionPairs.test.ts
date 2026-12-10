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

  it('keeps multiple-choice options on the question side', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Which is a mammal?', 'a) shark', 'b) dolphin', 'A: b')
      )
    ).toEqual([
      {
        question: ['Which is a mammal?', 'a) shark', 'b) dolphin'],
        answer: ['b'],
      },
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

  it('keeps a run of a: and b: option lines on the front', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Which one is a glorp?',
          'a: a blue zorb',
          'b: a teal gax',
          'c: a flim',
          'A: b'
        )
      )
    ).toEqual([
      {
        question: [
          'Which one is a glorp?',
          'a: a blue zorb',
          'b: a teal gax',
          'c: a flim',
        ],
        answer: ['b'],
      },
    ]);
  });

  it('keeps an A: option followed by a b) option on the front', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Pick the gax', 'A: zorb', 'b) gax', 'A: b')
      )
    ).toEqual([
      { question: ['Pick the gax', 'A: zorb', 'b) gax'], answer: ['b'] },
    ]);
  });

  it('drops a question whose options never get an answer line', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Pick the gax', 'a: zorb', 'b: gax', '', 'Q: Flim?', 'A: Film')
      )
    ).toEqual([{ question: ['Flim?'], answer: ['Film'] }]);
  });

  it('makes no card from lettered options spread over blank lines', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Capital of Zorbland?',
          '',
          'A: Flimtown',
          '',
          'B: Gaxville',
          '',
          'C: Nimburg',
          '',
          'Answer: B'
        )
      )
    ).toEqual([]);
  });

  it('keeps the same lettered options on the front when no blank line splits them', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Capital of Zorbland?',
          'A: Flimtown',
          'B: Gaxville',
          'C: Nimburg',
          'A: B'
        )
      )
    ).toEqual([
      {
        question: [
          'Capital of Zorbland?',
          'A: Flimtown',
          'B: Gaxville',
          'C: Nimburg',
        ],
        answer: ['B'],
      },
    ]);
  });

  it('makes no card when a blank line splits an a: option from its b: option', () => {
    expect(
      findPlainTextQuestionPairs(
        lines(
          'Q: Capital of Zorbland?',
          'a: Flimtown',
          '',
          'b: Gaxville',
          'c: Nimburg',
          'A: b'
        )
      )
    ).toEqual([]);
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

  it('keeps an option run under an answer off the back', () => {
    expect(
      findPlainTextQuestionPairs(
        lines('Q: Zorb shape?', 'A: Round', 'a: one guess', 'b: another guess')
      )
    ).toEqual([{ question: ['Zorb shape?'], answer: ['Round'] }]);
  });

  it('reads a lowercase a: answer that no b: line follows', () => {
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
