import bcrypt from 'bcryptjs';

import {
  isRetiredPassword,
  retiredPassword,
  signInNoteFor,
} from './retiredPassword';

const EARLIER_SECRET = 'the earlier password';
const earlierHash = bcrypt.hashSync(EARLIER_SECRET, 4);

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

describe('signInNoteFor', () => {
  it.each([
    ['a bcrypt hash', earlierHash, undefined],
    ['a bcrypt hash from before May 2026', '$2a$12$stored', undefined],
    ['a retired password', retiredPassword(earlierHash), 'passwordRetired'],
    [
      'a retired password from before May 2026',
      retiredPassword('$2a$12$earlier'),
      'passwordRetired',
    ],
    [
      'a retired value with nothing before it',
      retiredPassword(null),
      undefined,
    ],
    ['a legacy Google placeholder', 'legacy-google-password', 'google'],
    [
      'a retired legacy Google placeholder',
      retiredPassword('legacy-google-password'),
      'google',
    ],
    ['an empty password', '', undefined],
    ['a missing password', undefined, undefined],
  ])('reads %s', (_label, stored, expected) => {
    expect(signInNoteFor(stored)).toBe(expected);
  });
});
