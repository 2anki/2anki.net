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

const percentEncoded = (letter: string, hexCase: 'upper' | 'lower') => {
  const hex = letter.charCodeAt(0).toString(16);
  return `%${hexCase === 'upper' ? hex.toUpperCase() : hex}`;
};

function letterPositions(prefix: string): number[] {
  return [...prefix].flatMap((char, index) =>
    /[a-z]/i.test(char) ? [index] : []
  );
}

function withLetterAt(
  prefix: string,
  index: number,
  replacement: string
): string {
  return `${prefix.slice(0, index)}${replacement}${prefix.slice(index + 1)}`;
}

const FORMS: [string, (prefix: string, index: number) => string][] = [
  [
    'one letter percent-encoded',
    (prefix, index) =>
      withLetterAt(prefix, index, percentEncoded(prefix[index], 'upper')),
  ],
  [
    'one letter percent-encoded in lowercase hex',
    (prefix, index) =>
      withLetterAt(prefix, index, percentEncoded(prefix[index], 'lower')),
  ],
  [
    'one capital letter percent-encoded',
    (prefix, index) =>
      withLetterAt(
        prefix.toUpperCase(),
        index,
        percentEncoded(prefix[index].toUpperCase(), 'upper')
      ),
  ],
  [
    'one letter percent-encoded twice',
    (prefix, index) =>
      withLetterAt(
        prefix,
        index,
        `%25${percentEncoded(prefix[index], 'upper').slice(1)}`
      ),
  ],
];

function everyLetterEncodedInMixedCase(prefix: string): string {
  return [...prefix]
    .map((char, index) => {
      if (!/[a-z]/.test(char)) return char;
      const letter = index % 2 === 0 ? char.toUpperCase() : char;
      return percentEncoded(letter, index % 3 === 0 ? 'lower' : 'upper');
    })
    .join('');
}

const CASES = CAPABILITY_PREFIXES.flatMap((prefix) => [
  ...letterPositions(prefix).flatMap((index) =>
    FORMS.map(([form, build]) => [prefix, form, build(prefix, index)])
  ),
  [
    prefix,
    'every letter percent-encoded in mixed case',
    everyLetterEncodedInMixedCase(prefix),
  ],
]);

describe('redactUrlCredentials on percent-encoded letters', () => {
  it.each(CASES)(
    'removes the token after %s with %s: %s',
    (_prefix, _form, written) => {
      expect(redactUrlCredentials(`${written}${FAKE_TOKEN}/deck.apkg`)).toBe(
        `${written}<redacted>/deck.apkg`
      );
    }
  );

  it.each(CASES)(
    'removes the token after %s with %s in a referrer: %s',
    (_prefix, _form, written) => {
      expect(
        redactUrlCredentials(`https://2anki.net${written}${FAKE_TOKEN}`)
      ).toBe(`https://2anki.net${written}<redacted>`);
    }
  );

  it.each([
    [`/%64ownload/${FAKE_TOKEN}`, '/%64ownload/<redacted>'],
    [`/%44OWNLOAD/${FAKE_TOKEN}`, '/%44OWNLOAD/<redacted>'],
    [`/v%2F${FAKE_TOKEN}`, '/v%2F<redacted>'],
    [`/%76%2F${FAKE_TOKEN}`, '/%76%2F<redacted>'],
    [`/%56/${FAKE_TOKEN}`, '/%56/<redacted>'],
    [
      `GET /%61pi/%73hares/${FAKE_TOKEN} HTTP/1.1`,
      'GET /%61pi/%73hares/<redacted> HTTP/1.1',
    ],
  ])('removes the token from %s', (written, expected) => {
    expect(redactUrlCredentials(written)).toBe(expected);
  });

  it.each([
    '/%64ocs/getting-started',
    '/%64ownloads/archive.zip',
    '/%76ideo/intro',
    '/%61pi/upload/jobs/42',
    '/api/users/%6De',
    '/%61pi/%73hare/settings',
    '/docs/%73/getting-started',
    '/static/js/%76/main.js',
    '/search?q=%64ownload',
    '/%2564ocs/x',
  ])('leaves the ordinary path %s as it is', (url) => {
    expect(redactUrlCredentials(url)).toBe(url);
  });

  it('finishes a 256 KB run of encoded letters in linear time', () => {
    const run = '%64'.repeat(85 * 1024);
    const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET /${run} HTTP/1.1" 200 1 "https://2anki.net/${run}" "-"`;

    const started = performance.now();
    const redacted = redactUrlCredentials(line);
    const elapsedMs = performance.now() - started;

    expect(redacted).toBe(line);
    expect(elapsedMs).toBeLessThan(2000);
  });
});
