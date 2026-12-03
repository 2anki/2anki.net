import { isPageAccessLost, markPageAccessLost } from './pageAccessLost';

describe('pageAccessLost', () => {
  it('recognises an error once it is marked', () => {
    const error = new Error('page gone');

    markPageAccessLost(error);

    expect(isPageAccessLost(error)).toBe(true);
  });

  it.each([
    ['an unmarked error', new Error('other')],
    ['null', null],
    ['a string', 'page gone'],
  ])('does not recognise %s', (_label, value) => {
    expect(isPageAccessLost(value)).toBe(false);
  });
});
