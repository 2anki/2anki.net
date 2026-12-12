import { isNativeOAuthState } from './nativeOAuthState';

describe('isNativeOAuthState', () => {
  it.each([
    ['the bare native state', 'native', true],
    ['a signed native state', 'native:7:1000:abc', true],
    ['a Notion sign-in state', 'login:abc', false],
    ['a web connect state', 'connect:abc', false],
    ['a state that only starts with the word', 'nativeish', false],
    ['an empty state', '', false],
    ['no state', undefined, false],
  ])('reads %s as %s', (_case, state, expected) => {
    expect(isNativeOAuthState(state)).toBe(expected);
  });
});
