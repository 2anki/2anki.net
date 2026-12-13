import bcrypt from 'bcryptjs';

import {
  isRetiredPassword,
  loginFailureHint,
  retiredPassword,
} from './retiredPassword';

describe('retiredPassword', () => {
  it('never matches a password compare', () => {
    const retired = retiredPassword();

    expect(bcrypt.compareSync('any password at all', retired)).toBe(false);
    expect(bcrypt.compareSync('', retired)).toBe(false);
  });

  it('differs on every call', () => {
    expect(retiredPassword()).not.toBe(retiredPassword());
  });

  it('is recognised as retired', () => {
    expect(isRetiredPassword(retiredPassword())).toBe(true);
  });

  it.each([
    ['a bcrypt hash', bcrypt.hashSync('a password', 4)],
    ['a legacy value', 'legacy-google-password'],
    ['nothing', undefined],
  ])('does not take %s for a retired password', (_label, stored) => {
    expect(isRetiredPassword(stored)).toBe(false);
  });
});

describe('loginFailureHint', () => {
  it('points a retired password at a reset or a sign-in link', () => {
    expect(loginFailureHint(retiredPassword())).toBe('password_retired');
  });

  it('keeps the Google hint for a password that is not a bcrypt hash', () => {
    expect(loginFailureHint('legacy-google-password')).toBe('google');
  });

  it('gives no hint for a bcrypt hash', () => {
    expect(loginFailureHint('$2b$12$abcdefghijklmnopqrstuv')).toBeUndefined();
  });

  it('gives no hint when nothing is stored', () => {
    expect(loginFailureHint(undefined)).toBeUndefined();
  });
});
