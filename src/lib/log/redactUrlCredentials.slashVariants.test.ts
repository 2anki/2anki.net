import { redactUrlCredentials } from './redactUrlCredentials';

const FAKE_TOKEN = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

const CAPABILITY_PREFIXES = [
  '/s/',
  '/v/',
  '/download/',
  '/api/shares/',
  '/users/r/',
  '/api/users/r/',
  '/api/users/verify/',
  '/api/users/magic/',
  '/api/download/recover/',
  '/api/mcp/decks/',
];

const FORMS: [string, (prefix: string) => string][] = [
  ['plain', (prefix) => prefix],
  ['with a leading doubled slash', (prefix) => `/${prefix}`],
  ['with a doubled slash before the token', (prefix) => `${prefix}/`],
  ['with every slash doubled', (prefix) => prefix.replaceAll('/', '//')],
  ['with every slash tripled', (prefix) => prefix.replaceAll('/', '///')],
  ['with encoded slashes', (prefix) => prefix.replaceAll('/', '%2F')],
  ['with lowercase encoded slashes', (prefix) => prefix.replaceAll('/', '%2f')],
  ['with slashes encoded twice', (prefix) => prefix.replaceAll('/', '%252F')],
  [
    'with an encoded slash after a raw one',
    (prefix) => `/${prefix.replaceAll('/', '%2F')}`,
  ],
  ['with a doubled encoded slash before the token', (prefix) => `${prefix}%2F`],
];

const CASES = CAPABILITY_PREFIXES.flatMap((prefix) =>
  FORMS.map(([form, build]) => [prefix, form, build(prefix)])
);

describe('redactUrlCredentials on repeated and encoded slashes', () => {
  it.each(CASES)(
    'removes the token after %s %s: %s',
    (_prefix, _form, written) => {
      expect(redactUrlCredentials(`${written}${FAKE_TOKEN}/deck.apkg`)).toBe(
        `${written}<redacted>/deck.apkg`
      );
    }
  );

  it.each(CASES)(
    'removes the token after %s %s in a referrer: %s',
    (_prefix, _form, written) => {
      expect(
        redactUrlCredentials(`https://2anki.net${written}${FAKE_TOKEN}`)
      ).toBe(`https://2anki.net${written}<redacted>`);
    }
  );

  it.each(CASES)(
    'removes the token after %s %s in a return address: %s',
    (_prefix, _form, written) => {
      const encoded = written.replaceAll('/', '%2F');
      expect(
        redactUrlCredentials(`/login?next=${encoded}${FAKE_TOKEN}&lang=en`)
      ).toBe(`/login?next=${encoded}<redacted>&lang=en`);
    }
  );

  it.each([
    '/docs//s/getting-started',
    '/static//js/s/main.js',
    '/api/upload//jobs/42/download',
    '/api/notion//v/page-1',
  ])('leaves the lookalike path %s as it is', (url) => {
    expect(redactUrlCredentials(url)).toBe(url);
  });

  it('finishes a 256 KB run of slashes in linear time', () => {
    const run = '/'.repeat(256 * 1024);
    const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET ${run} HTTP/1.1" 200 1 "https://2anki.net${run}" "-"`;

    const started = performance.now();
    const redacted = redactUrlCredentials(line);
    const elapsedMs = performance.now() - started;

    expect(redacted).toBe(line);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
