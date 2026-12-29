import {
  parseConversionOutcome,
  parseFeedbackFileFormat,
} from './ratedConversion';

describe('parseFeedbackFileFormat', () => {
  it.each([
    ['pdf', 'pdf'],
    ['XLSX', 'xlsx'],
    ['notion', 'notion'],
    ['photo', 'photo'],
    ['cardiology.pdf', null],
    ['other', null],
    ['hasOwnProperty', null],
    [undefined, null],
  ])('reads %j as %j', (value, expected) => {
    expect(parseFeedbackFileFormat(value)).toBe(expected);
  });
});

describe('parseConversionOutcome', () => {
  it.each([
    ['success', 'success'],
    ['failure', 'failure'],
    ['Success', null],
    ['valueOf', null],
    [undefined, null],
  ])('reads %j as %j', (value, expected) => {
    expect(parseConversionOutcome(value)).toBe(expected);
  });
});
