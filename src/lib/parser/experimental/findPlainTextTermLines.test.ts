import { findPlainTextTermLines } from './findPlainTextTermLines';

const lines = (...rows: string[]) => rows.join('\n');

describe('findPlainTextTermLines', () => {
  it('reads a term line from each separator', () => {
    expect(
      findPlainTextTermLines(
        lines('t1: one', 't2 :: two', 't3：three', 't4 – four', 't5 — five')
      )
    ).toEqual([
      { question: ['t1'], answer: ['one'] },
      { question: ['t2'], answer: ['two'] },
      { question: ['t3'], answer: ['three'] },
      { question: ['t4'], answer: ['four'] },
      { question: ['t5'], answer: ['five'] },
    ]);
  });

  it('reads Windows line endings and a byte order mark', () => {
    expect(
      findPlainTextTermLines('\uFEFFOsmosis: water\r\nIon: charged\r\n')
    ).toEqual([
      { question: ['Osmosis'], answer: ['water'] },
      { question: ['Ion'], answer: ['charged'] },
    ]);
  });

  it('reads the file when term lines are more than half its text lines', () => {
    expect(
      findPlainTextTermLines(
        lines('# Title', 'Week one', 'Ion: charged', 'Atom: small')
      )
    ).toEqual([
      { question: ['Ion'], answer: ['charged'] },
      { question: ['Atom'], answer: ['small'] },
    ]);
  });

  it('reads nothing when term lines are half its text lines or fewer', () => {
    expect(
      findPlainTextTermLines(
        lines('Week one', 'Week two', 'Ion: charged', 'Atom: small')
      )
    ).toEqual([]);
  });

  it.each([
    ['a question label', 'Q: what?'],
    ['a numbered question label', 'Question 2: what?'],
    ['an answer label', 'Answer: B'],
    ['an option letter', 'C: Nimburg'],
    ['a front over 80 characters', `${'x'.repeat(81)}: back`],
    ['an empty front', ': back'],
    ['a cloze marker in the front', 'The {{c1::cell}}'],
  ])('reads no term from %s', (_label, line) => {
    expect(findPlainTextTermLines(lines(line, line))).toEqual([]);
  });
});
