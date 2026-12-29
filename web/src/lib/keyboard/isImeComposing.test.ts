import { isImeComposing } from './isImeComposing';

describe('isImeComposing', () => {
  it.each([
    ['a React event mid-composition', { nativeEvent: { isComposing: true } }],
    ['a DOM event mid-composition', { isComposing: true }],
    ['the Safari IME process key code', { keyCode: 229 }],
  ])('is true for %s', (_label, event) => {
    expect(isImeComposing(event)).toBe(true);
  });

  it.each([
    [
      'an ordinary React Enter',
      { nativeEvent: { isComposing: false }, keyCode: 13 },
    ],
    ['an ordinary DOM Enter', { isComposing: false, keyCode: 13 }],
  ])('is false for %s', (_label, event) => {
    expect(isImeComposing(event)).toBe(false);
  });
});
