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
      'a Notion connect challenge encoded twice',
      'Connect failed for /login?redirect=%252Fapi%252Fnotion%252Fget-notion-link%253Fchallenge%253DfAkEcHaLlEnGe0aB1cD2eF3',
      'fAkEcHaLlEnGe0aB1cD2eF3',
    ],
    [
      'a connector deck id encoded twice',
      'Download failed for /login?redirect=%252Fapi%252Fmcp%252Fdecks%252FfAkEdEcK0aB1cD2eF3%252Fdownload',
      'fAkEdEcK0aB1cD2eF3',
    ],
    [
      'a password reset token',
      '/users/r/fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT',
      'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT',
    ],
    [
      'an email address in a knex query',
      `update "users" set "patreon" = true where "email" = 'buyer.name+tag@mail.example.co.uk' - Connection terminated`,
      'buyer.name+tag@mail.example.co.uk',
    ],
  ])('removes %s', (_shape, text, secret) => {
    expect(redactLogText(text)).not.toContain(secret);
  });

  it('replaces an email address with a placeholder', () => {
    expect(redactLogText('where "email" = \'reader@example.com\'')).toBe(
      'where "email" = \'<email>\''
    );
  });

  it.each([
    ['a Stripe request id', 'Stripe request req_fAkE1aB2cD3eF4 failed'],
    ['a package version', 'loaded stripe@20.1.0 and react@19.2.3'],
  ])('keeps %s', (_shape, text) => {
    expect(redactLogText(text)).toBe(text);
  });

  it('keeps text with nothing to redact byte for byte', () => {
    const text = 'Request failed for https://2anki.net/upload with status 502';

    expect(redactLogText(text)).toBe(text);
  });
});
