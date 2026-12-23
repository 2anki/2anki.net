import {
  ACCOUNT_FAILURE_LIMIT,
  PasswordLoginThrottle,
  knownAccountLoginAttempt,
  unknownAccountLoginAttempt,
} from './passwordLoginThrottle';

function failAccount(
  throttle: PasswordLoginThrottle,
  identifier: string,
  ip: string
) {
  for (let i = 0; i < ACCOUNT_FAILURE_LIMIT; i += 1) {
    throttle.recordFailure(unknownAccountLoginAttempt(identifier, ip));
  }
}

describe('unknownAccountLoginAttempt', () => {
  it('shares one account key across addresses in the same IPv6 /64', () => {
    expect(
      unknownAccountLoginAttempt('learner@example.com', '2001:db8:1:2::a')
    ).toEqual(
      unknownAccountLoginAttempt('learner@example.com', '2001:db8:1:2::b')
    );
  });

  it('shares one key between an IPv4 address and its IPv4-mapped IPv6 form', () => {
    expect(
      unknownAccountLoginAttempt('learner@example.com', '203.0.113.7')
    ).toEqual(
      unknownAccountLoginAttempt('learner@example.com', '::ffff:203.0.113.7')
    );
  });

  it('keeps neither the identifier nor the address in the keys', () => {
    const attempt = unknownAccountLoginAttempt(
      'learner@example.com',
      '203.0.113.7'
    );

    expect(JSON.stringify(attempt)).not.toMatch(/learner|203\.0\.113/);
  });
});

describe('knownAccountLoginAttempt', () => {
  it('shares one account key across addresses in the same IPv6 /64', () => {
    expect(knownAccountLoginAttempt(42, '2001:db8:1:2::a')).toEqual(
      knownAccountLoginAttempt(42, '2001:db8:1:2::b')
    );
  });

  it('keeps an account apart from an unknown identifier that spells its id', () => {
    expect(knownAccountLoginAttempt(42, '203.0.113.7').accountKey).not.toBe(
      unknownAccountLoginAttempt('user:42', '203.0.113.7').accountKey
    );
  });
});

describe('PasswordLoginThrottle', () => {
  it('names the account as the reason when the account limit is hit', () => {
    const throttle = new PasswordLoginThrottle(() => 0);
    failAccount(throttle, 'learner@example.com', '2001:db8:1:2::a');

    expect(
      throttle.verdict(
        unknownAccountLoginAttempt('learner@example.com', '2001:db8:1:2::ffff')
      )
    ).toEqual({
      allowed: false,
      reason: 'throttled_account',
      retryAfterSeconds: 900,
    });
  });

  it('takes back the charge a successful sign-in paid up front from its network', () => {
    const throttle = new PasswordLoginThrottle(() => 0);
    for (let account = 0; account < 20; account += 1) {
      failAccount(throttle, `student${account}@example.com`, '203.0.113.7');
    }
    const signedIn = knownAccountLoginAttempt(7, '203.0.113.7');

    throttle.recordSuccess(signedIn);

    expect(
      throttle.verdict(
        unknownAccountLoginAttempt('new@example.com', '203.0.113.7')
      )
    ).toEqual({ allowed: true });
  });

  it('names the network as the reason when only the network limit is hit', () => {
    const throttle = new PasswordLoginThrottle(() => 0);
    for (let account = 0; account < 20; account += 1) {
      failAccount(throttle, `student${account}@example.com`, '203.0.113.7');
    }

    expect(
      throttle.verdict(
        unknownAccountLoginAttempt('new@example.com', '203.0.113.7')
      )
    ).toEqual({
      allowed: false,
      reason: 'throttled_network',
      retryAfterSeconds: 900,
    });
  });
});
