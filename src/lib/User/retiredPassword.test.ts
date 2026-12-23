import bcrypt from 'bcryptjs';

import {
  isRetiredPassword,
  loginFailureHint,
  retiredPassword,
} from './retiredPassword';

const EARLIER_SECRET = 'the earlier password';
const earlierHash = bcrypt.hashSync(EARLIER_SECRET, 4);
const compare = (plain: string, hash: string) => bcrypt.compare(plain, hash);

describe('retiredPassword', () => {
  it('never matches a password compare, the earlier password included', () => {
    const retired = retiredPassword(earlierHash);

    expect(bcrypt.compareSync(EARLIER_SECRET, retired)).toBe(false);
    expect(bcrypt.compareSync('any password at all', retired)).toBe(false);
    expect(bcrypt.compareSync('', retired)).toBe(false);
  });

  it('is recognised as retired', () => {
    expect(isRetiredPassword(retiredPassword(earlierHash))).toBe(true);
  });

  it('is retired when nothing was stored before', () => {
    expect(isRetiredPassword(retiredPassword(null))).toBe(true);
  });

  it.each([
    ['a bcrypt hash', earlierHash],
    ['a legacy value', 'legacy-google-password'],
    ['nothing', undefined],
  ])('does not take %s for a retired password', (_label, stored) => {
    expect(isRetiredPassword(stored)).toBe(false);
  });
});

describe('loginFailureHint', () => {
  it('points someone who typed the retired password at a reset or a login link', async () => {
    expect(
      await loginFailureHint(
        retiredPassword(earlierHash),
        EARLIER_SECRET,
        compare
      )
    ).toBe('password_retired');
  });

  it('gives no hint to someone who typed any other password for an account with a retired one', async () => {
    expect(
      await loginFailureHint(retiredPassword(earlierHash), 'a guess', compare)
    ).toBeUndefined();
  });

  it('gives no hint for a retired value with no earlier password', async () => {
    expect(
      await loginFailureHint(retiredPassword(null), EARLIER_SECRET, compare)
    ).toBeUndefined();
  });

  it('keeps the Google hint for a password that is not a bcrypt hash', async () => {
    expect(
      await loginFailureHint('legacy-google-password', 'a guess', compare)
    ).toBe('google');
  });

  it('gives no hint for a bcrypt hash', async () => {
    expect(
      await loginFailureHint(earlierHash, 'a guess', compare)
    ).toBeUndefined();
  });

  it('gives no hint when nothing is stored', async () => {
    expect(
      await loginFailureHint(undefined, 'a guess', compare)
    ).toBeUndefined();
  });
});
