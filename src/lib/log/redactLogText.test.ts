import { redactLogText } from './redactLogText';

describe('redactLogText', () => {
  it.each([
    [
      'a Stripe customer id',
      'customer cus_Qx1aBcD2eFgH3i failed',
      'cus_Qx1aBcD2eFgH3i',
    ],
    [
      'a Notion connect challenge',
      '/api/notion/get-notion-link?challenge=fAkEcHaLlEnGe0aB1cD2eF3',
      'fAkEcHaLlEnGe0aB1cD2eF3',
    ],
    [
      'a native Notion connect state',
      '/api/notion/callback?code=x&state=native:fAkEsTaTe4gH5iJ6kL7mN8',
      'fAkEsTaTe4gH5iJ6kL7mN8',
    ],
    [
      'a password reset token',
      '/users/r/fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT',
      'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT',
    ],
  ])('removes %s', (_shape, text, secret) => {
    expect(redactLogText(text)).not.toContain(secret);
  });

  it('keeps text with nothing to redact byte for byte', () => {
    const text = 'Request failed for https://2anki.net/upload with status 502';

    expect(redactLogText(text)).toBe(text);
  });
});
