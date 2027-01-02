import { OPS_OWNER_EMAIL, isOpsOwnerEmail } from './opsOwner';

describe('isOpsOwnerEmail', () => {
  it.each([OPS_OWNER_EMAIL, OPS_OWNER_EMAIL.toUpperCase()])(
    'recognises the ops owner whatever the letter case: %s',
    (email) => {
      expect(isOpsOwnerEmail(email)).toBe(true);
    }
  );

  it.each([
    'learner@example.com',
    `x${OPS_OWNER_EMAIL}`,
    `${OPS_OWNER_EMAIL}.example.com`,
    '',
    null,
    undefined,
  ])('rejects %s', (email) => {
    expect(isOpsOwnerEmail(email)).toBe(false);
  });
});
