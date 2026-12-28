import { withoutBearerSegment } from './withoutBearerSegment';

const TOKEN = '0b7c6a1e-4f7d-4c39-9a51-3f0e2d8b9c10';

const CAPABILITY_PREFIXES = [
  '/download/',
  '/v/',
  '/api/shares/',
  '/api/download/recover/',
  '/api/users/r/',
  '/api/users/magic/',
  '/api/users/verify/',
  '/api/mcp/decks/',
];

const FORMS: [string, (prefix: string) => string][] = [
  ['plain', (prefix) => `${prefix}${TOKEN}`],
  ['with a trailing segment', (prefix) => `${prefix}${TOKEN}/bulk`],
  ['with a leading doubled slash', (prefix) => `/${prefix}${TOKEN}`],
  ['with a doubled slash before the token', (prefix) => `${prefix}/${TOKEN}`],
  [
    'with every slash doubled',
    (prefix) => `${prefix.replaceAll('/', '//')}${TOKEN}`,
  ],
  [
    'with encoded slashes',
    (prefix) => `${prefix.replaceAll('/', '%2F')}${TOKEN}`,
  ],
  [
    'with lowercase encoded slashes',
    (prefix) => `${prefix.replaceAll('/', '%2f')}${TOKEN}`,
  ],
  [
    'with slashes encoded twice',
    (prefix) => `${prefix.replaceAll('/', '%252F')}${TOKEN}`,
  ],
  ['in capitals', (prefix) => `${prefix.toUpperCase()}${TOKEN}`],
];

const CASES = CAPABILITY_PREFIXES.flatMap((prefix) =>
  FORMS.map(
    ([form, build]) => [prefix, form, build(prefix)] as [string, string, string]
  )
);

describe('withoutBearerSegment on capability routes', () => {
  it.each(CASES)('keeps only %s of the path %s: %s', (prefix, _form, path) => {
    expect(withoutBearerSegment(path)).toBe(prefix);
  });

  it.each([
    '/download',
    '/downloads/abc',
    '/v',
    '/video/abc',
    '/api/shares',
    '/api/users/me',
    '/api/mcp',
    '/api/upload/jobs/42/download',
  ])('returns the non-capability path %s as it was', (path) => {
    expect(withoutBearerSegment(path)).toBe(path);
  });
});
