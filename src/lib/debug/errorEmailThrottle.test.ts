import {
  ERROR_EMAIL_HOURLY_CEILING,
  ERROR_EMAIL_WINDOW_MS,
  ErrorEmailThrottle,
  errorEmailSignature,
} from './errorEmailThrottle';

describe('ErrorEmailThrottle', () => {
  it('forgets signatures once their window has passed', () => {
    let now = 0;
    const throttle = new ErrorEmailThrottle(() => now);

    for (let i = 0; i < 1000; i++) {
      expect(throttle.check(`signature ${'x'.repeat(i + 1)}`)).toBe('send');
      now += ERROR_EMAIL_WINDOW_MS;
    }

    expect(throttle.trackedSignatureCount).toBe(1);
  });

  it('tracks no more signatures than the hourly ceiling allows to send', () => {
    const throttle = new ErrorEmailThrottle(() => 0);

    for (let i = 0; i < 1000; i++) {
      throttle.check(`signature ${'x'.repeat(i + 1)}`);
    }

    expect(throttle.trackedSignatureCount).toBe(ERROR_EMAIL_HOURLY_CEILING);
  });

  it('reports why an email was held back', () => {
    const throttle = new ErrorEmailThrottle(() => 0);
    throttle.check('repeat');

    expect(throttle.check('repeat')).toBe('same-signature');
  });
});

describe('errorEmailSignature', () => {
  it.each([
    ['Error', 'job 12 failed', 'Error:job # failed'],
    [
      'Error',
      'deck 550e8400-e29b-41d4-a716-446655440000 gone',
      'Error:deck # gone',
    ],
    ['TypeError', '  spaced\n\tout  ', 'TypeError:spaced out'],
  ])('normalizes %s "%s"', (name, message, expected) => {
    expect(errorEmailSignature(name, message)).toBe(expected);
  });

  it('caps the message part of the signature', () => {
    expect(errorEmailSignature('Error', 'y'.repeat(5000))).toHaveLength(
      'Error:'.length + 200
    );
  });
});
