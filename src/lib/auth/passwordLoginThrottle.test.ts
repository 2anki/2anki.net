import {
  ACCOUNT_FAILURE_LIMIT,
  PasswordLoginThrottle,
  passwordLoginAttempt,
} from './passwordLoginThrottle';

function failAccount(
  throttle: PasswordLoginThrottle,
  identifier: string,
  ip: string
) {
  for (let i = 0; i < ACCOUNT_FAILURE_LIMIT; i += 1) {
    throttle.recordFailure(passwordLoginAttempt(identifier, ip));
  }
}

describe('passwordLoginAttempt', () => {
  it('shares one account key across addresses in the same IPv6 /64', () => {
    expect(
      passwordLoginAttempt('learner@example.com', '2001:db8:1:2::a')
    ).toEqual(passwordLoginAttempt('learner@example.com', '2001:db8:1:2::b'));
  });

  it('shares one key between an IPv4 address and its IPv4-mapped IPv6 form', () => {
    expect(passwordLoginAttempt('learner@example.com', '203.0.113.7')).toEqual(
      passwordLoginAttempt('learner@example.com', '::ffff:203.0.113.7')
    );
  });

  it('keeps neither the identifier nor the address in the keys', () => {
    const attempt = passwordLoginAttempt('learner@example.com', '203.0.113.7');

    expect(JSON.stringify(attempt)).not.toMatch(/learner|203\.0\.113/);
  });
});

describe('PasswordLoginThrottle', () => {
  it('names the account as the reason when the account limit is hit', () => {
    const throttle = new PasswordLoginThrottle(() => 0);
    failAccount(throttle, 'learner@example.com', '2001:db8:1:2::a');

    expect(
      throttle.verdict(
        passwordLoginAttempt('learner@example.com', '2001:db8:1:2::ffff')
      )
    ).toEqual({
      allowed: false,
      reason: 'throttled_account',
      retryAfterSeconds: 900,
    });
  });

  it('names the network as the reason when only the network limit is hit', () => {
    const throttle = new PasswordLoginThrottle(() => 0);
    for (let account = 0; account < 20; account += 1) {
      failAccount(throttle, `student${account}@example.com`, '203.0.113.7');
    }

    expect(
      throttle.verdict(passwordLoginAttempt('new@example.com', '203.0.113.7'))
    ).toEqual({
      allowed: false,
      reason: 'throttled_network',
      retryAfterSeconds: 900,
    });
  });
});
