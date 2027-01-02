import { OPS_OWNER_EMAIL, isOpsOwner } from './opsOwner';

describe('isOpsOwner', () => {
  it.each([OPS_OWNER_EMAIL, OPS_OWNER_EMAIL.toUpperCase()])(
    'recognises the confirmed ops owner whatever the letter case: %s',
    (email) => {
      expect(isOpsOwner({ email, email_verified: true })).toBe(true);
    }
  );

  it('recognises a confirmed address as SQLite stores it', () => {
    expect(isOpsOwner({ email: OPS_OWNER_EMAIL, email_verified: 1 })).toBe(
      true
    );
  });

  it.each([false, 0, null, undefined])(
    'rejects the owner address when its confirmation is %s',
    (email_verified) => {
      expect(isOpsOwner({ email: OPS_OWNER_EMAIL, email_verified })).toBe(
        false
      );
    }
  );

  it.each([
    'learner@example.com',
    `x${OPS_OWNER_EMAIL}`,
    `${OPS_OWNER_EMAIL}.example.com`,
    '',
    null,
    undefined,
  ])('rejects the confirmed address %s', (email) => {
    expect(isOpsOwner({ email, email_verified: true })).toBe(false);
  });

  it.each([null, undefined])('rejects a missing account: %s', (account) => {
    expect(isOpsOwner(account)).toBe(false);
  });
});
