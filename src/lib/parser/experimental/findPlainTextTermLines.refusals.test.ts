import { findPlainTextTermLines } from './findPlainTextTermLines';

const lines = (...rows: string[]) => rows.join('\n');

const tenTerms = Array.from(
  { length: 10 },
  (_, i) => `Term ${i + 1}: meaning ${i + 1}`
);

const twoTerms = ['Ion: charged', 'Atom: small'];

const TWO_TERM_PAIRS = [
  { question: ['Ion'], answer: ['charged'] },
  { question: ['Atom'], answer: ['small'] },
];

describe('findPlainTextTermLines refuses files that are not term lists', () => {
  it('keeps a list where one term in ten repeats', () => {
    const pairs = findPlainTextTermLines(
      lines(...tenTerms.slice(0, 9), 'term 1: meaning again')
    );

    expect(pairs).toHaveLength(10);
  });

  it('reads nothing when more than a fifth of the fronts repeat', () => {
    expect(
      findPlainTextTermLines(
        lines(...tenTerms.slice(0, 7), 'Term 1: a', 'Term 2: b', 'Term 3: c')
      )
    ).toEqual([]);
  });

  it.each([
    ['an ISO date', '2026-12-31 boot: ok'],
    ['a slashed date', '31/12/2026 boot: ok'],
    ['a time', '10:30 Gax: hello'],
    ['a bracketed time', '[10:30:00] Gax: hello'],
    ['a parenthesised date', '(2026-12-31) Gax: hello'],
  ])('drops a line whose front starts with %s', (_label, line) => {
    expect(findPlainTextTermLines(lines(line, ...twoTerms))).toEqual(
      TWO_TERM_PAIRS
    );
  });

  it('keeps a year or a year range as a front', () => {
    expect(
      findPlainTextTermLines(lines('1066: Hastings', '1914-1918: the war'))
    ).toEqual([
      { question: ['1066'], answer: ['Hastings'] },
      { question: ['1914-1918'], answer: ['the war'] },
    ]);
  });

  it.each(['From', 'subject', 'Date', 'Reply-To', 'Note', 'EXAMPLE', 'Tip'])(
    'drops a line whose front is the label %s',
    (label) => {
      expect(
        findPlainTextTermLines(lines(`${label}: text`, ...twoTerms))
      ).toEqual(TWO_TERM_PAIRS);
    }
  );

  it.each([
    ['a comma', '"name": "build",'],
    ['an opening brace', '"scripts": {'],
    ['an opening bracket', '"files": ['],
  ])('drops a line whose back ends with %s', (_label, line) => {
    expect(findPlainTextTermLines(lines(line, ...twoTerms))).toEqual(
      TWO_TERM_PAIRS
    );
  });

  it('drops a line whose front opens a brace', () => {
    expect(findPlainTextTermLines(lines('{"a": 1}', ...twoTerms))).toEqual(
      TWO_TERM_PAIRS
    );
  });
});

describe('findPlainTextTermLines scans long lines in one pass', () => {
  it('reads a 200 000 character run of colons', () => {
    expect(findPlainTextTermLines(':'.repeat(200_000))).toEqual([]);
  });

  it('reads 70 000 unspaced en dashes', () => {
    expect(findPlainTextTermLines('x –'.repeat(70_000))).toEqual([]);
  });
});
