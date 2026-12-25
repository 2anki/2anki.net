import { isBoundedText, isPickedByteCount } from './pickShape';

const TEN_TIB = 10 * 1024 ** 4;

describe('isPickedByteCount', () => {
  it.each([
    ['zero', 0],
    ['a typical file', 123_456],
    ['exactly 10 TiB', TEN_TIB],
  ])('accepts %s', (_label, value) => {
    expect(isPickedByteCount(value)).toBe(true);
  });

  it.each([
    ['one byte over 10 TiB', TEN_TIB + 1],
    ['a negative size', -1],
    ['a fractional size', 1.5],
    ['NaN', Number.NaN],
    ['a numeric string', '123'],
  ])('rejects %s', (_label, value) => {
    expect(isPickedByteCount(value)).toBe(false);
  });
});

describe('isBoundedText', () => {
  it.each([
    ['one character', 'a'],
    ['exactly the cap', 'a'.repeat(8)],
  ])('accepts %s', (_label, value) => {
    expect(isBoundedText(value, 8)).toBe(true);
  });

  it.each([
    ['an empty string', ''],
    ['one character over the cap', 'a'.repeat(9)],
    ['a number', 1],
    ['a list of strings', ['a']],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s', (_label, value) => {
    expect(isBoundedText(value, 8)).toBe(false);
  });
});
