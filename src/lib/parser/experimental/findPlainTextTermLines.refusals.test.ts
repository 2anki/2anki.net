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

  it('keeps a short list where one term repeats', () => {
    const pairs = findPlainTextTermLines(
      lines(
        'el gato: the cat',
        'el perro: the dog',
        'la casa: the house',
        'el gato: cat (m)'
      )
    );

    expect(pairs).toHaveLength(4);
  });

  it('keeps fronts that name Object.prototype members', () => {
    expect(
      findPlainTextTermLines('__proto__: a\nconstructor: b\ntoString: c')
    ).toEqual([
      { question: ['__proto__'], answer: ['a'] },
      { question: ['constructor'], answer: ['b'] },
      { question: ['toString'], answer: ['c'] },
    ]);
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
    ['a syslog timestamp', 'Dec 31 10:30:00 host sshd[1201]: ok'],
    ['a bracketed level', '[warning] cache: miss'],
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

describe('findPlainTextTermLines known limits', () => {
  it('converts flat key: value config', () => {
    expect(
      findPlainTextTermLines(lines('host: localhost', 'port: 5432', 'user: a'))
    ).toEqual([
      { question: ['host'], answer: ['localhost'] },
      { question: ['port'], answer: ['5432'] },
      { question: ['user'], answer: ['a'] },
    ]);
  });

  it.each([
    ['a dotted section number', '1.2.10 Mitosis: cell division'],
    ['a full date', '14/07/1789: Bastille'],
    ['a chapter and verse', '3:16: a verse'],
  ])('drops a line whose front is %s', (_label, line) => {
    expect(findPlainTextTermLines(lines(line, ...twoTerms))).toEqual(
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
