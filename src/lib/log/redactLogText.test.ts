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

  it.each([
    [
      'a password in escaped JSON inside an error message',
      'Upstream said {"error":"{\\"password\\":\\"fAkEpAsSwOrD0aB1cD2eF3\\"}"}',
      'Upstream said {"error":"{\\"password\\":\\"<redacted>\\"}"}',
    ],
    [
      'a password query value encoded twice in a request address',
      '/login?redirect=%252Fupload%2526password%253DfAkEpAsSwOrD0aB1cD2eF3',
      '/login?redirect=%252Fupload%2526password%253D<redacted>',
    ],
    [
      'a code and a JSON secret in one address encoded twice',
      '/login?redirect=%252Fcallback%253Fcode%253DfAkEcOdE0aB1cD2%2526state%253D%257B%2522secret%2522%253A%2522fAkEsEcReT3eF4gH5%2522%257D',
      '/login?redirect=%252Fcallback%253Fcode%253D<redacted>%2526state%253D%257B%2522secret%2522%253A%2522<redacted>%2522%257D',
    ],
  ])('masks %s', (_shape, text, redacted) => {
    expect(redactLogText(text)).toBe(redacted);
  });

  it.each([
    [
      'an error message that quotes JSON with no secret',
      'Upstream said {"error":"{\\"type\\":\\"overloaded\\",\\"retry\\":2}"}',
    ],
    ['a query with no secret', '/upload?step=2&lang=en&redirect=%252Fhome'],
  ])('keeps %s byte for byte', (_shape, text) => {
    expect(redactLogText(text)).toBe(text);
  });

  it('masks a secret field ahead of a long hostile tail without stalling', () => {
    const tail = `&${'%25'.repeat(50_000)}${'\\"token'.repeat(20_000)}`;
    const text = `{\\"password\\":\\"fAkEpAsSwOrD0aB1cD2eF3\\"}${tail}`;

    expect(redactLogText(text)).toBe(
      `{\\"password\\":\\"<redacted>\\"}${tail}`
    );
  });
});
