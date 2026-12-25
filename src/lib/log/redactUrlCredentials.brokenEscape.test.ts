import { redactUrlCredentials } from './redactUrlCredentials';

const FAKE_TOKEN = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

describe('redactUrlCredentials with a broken escape right after the token', () => {
  it.each([
    [
      'a trailing %',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%`,
      '%2Fusers%2Fr%2F<redacted>',
    ],
    [
      'a trailing %2',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%2`,
      '%2Fusers%2Fr%2F<redacted>',
    ],
    [
      'a trailing %252',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%252`,
      '%2Fusers%2Fr%2F<redacted>',
    ],
    [
      'a trailing %25 in a query token',
      `/login?redirect=%2Fauth%2Fmagic%3Ftoken%3D${FAKE_TOKEN}%25`,
      '%3Ftoken%3D<redacted>',
    ],
  ])('removes the token followed by %s', (_shape, url, kept) => {
    const redacted = redactUrlCredentials(url);

    expect(redacted).not.toContain(FAKE_TOKEN);
    expect(redacted).toContain(kept);
  });
});
