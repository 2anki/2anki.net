import {
  ACCOUNT_WIDE_ATTEMPT_LIMIT,
  ACCOUNT_WIDE_WINDOW_MS,
} from './PasswordAttemptCap';

describe('password attempt cap limits', () => {
  it('allows 20 attempts per account', () => {
    expect(ACCOUNT_WIDE_ATTEMPT_LIMIT).toBe(20);
  });

  it('counts attempts over a 15-minute window', () => {
    expect(ACCOUNT_WIDE_WINDOW_MS).toBe(900_000);
  });
});
