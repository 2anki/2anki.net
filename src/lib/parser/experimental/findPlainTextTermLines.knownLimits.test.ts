import { findPlainTextTermLines } from './findPlainTextTermLines';

const lines = (...rows: string[]) => rows.join('\n');

const fronts = (text: string) =>
  findPlainTextTermLines(text).map((pair) => pair.question.join(' '));

describe('findPlainTextTermLines known limits that still convert', () => {
  it('converts a three-line transcript with one repeated speaker', () => {
    expect(
      fronts(
        lines(
          'Teacher: Good morning everyone.',
          'Student: Good morning.',
          'Teacher: Open your books to page ten.'
        )
      )
    ).toEqual(['Teacher', 'Student', 'Teacher']);
  });

  it('converts a three-line level log with one repeated level', () => {
    expect(
      fronts(lines('ERROR: db failed', 'WARN: retry', 'ERROR: db failed again'))
    ).toEqual(['ERROR', 'WARN', 'ERROR']);
  });

  it.each([
    [
      'an nginx error log',
      '2026/12/31 10:30:00 [error] 123#0: *1 open() failed',
    ],
    ['a syslog with a priority prefix', '<13>Dec 31 10:30:00 host sshd[1]: ok'],
    ['a Python log with a space after the logger', 'WARNING:app: disk low'],
  ])('converts %s with one repeated front', (_name, row) => {
    expect(findPlainTextTermLines(lines(row, `${row} again`))).toHaveLength(2);
  });
});
