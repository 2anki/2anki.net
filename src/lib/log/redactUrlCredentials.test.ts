import { redactUrlCredentials } from './redactUrlCredentials';

const FAKE_TOKEN = 'fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';
const SECOND_FAKE_TOKEN = 'sEcOnD0fAkE1tOkEn2zY3xW4vU5tS6rQ7pO8nM9';

describe('redactUrlCredentials', () => {
  it.each([
    [
      'the magic link page',
      `/auth/magic?token=${FAKE_TOKEN}&redirect=%2Fupload`,
      '/auth/magic?token=<redacted>&redirect=%2Fupload',
    ],
    [
      'the magic link lookup',
      `/api/users/magic/${FAKE_TOKEN}?redirect=%2Fupload`,
      '/api/users/magic/<redacted>?redirect=%2Fupload',
    ],
    [
      'the password reset page',
      `/users/r/${FAKE_TOKEN}`,
      '/users/r/<redacted>',
    ],
    [
      'the password reset check',
      `/api/users/r/${FAKE_TOKEN}`,
      '/api/users/r/<redacted>',
    ],
    [
      'the email verification link',
      `/api/users/verify/${FAKE_TOKEN}`,
      '/api/users/verify/<redacted>',
    ],
    [
      'the anonymous deck recovery link',
      `/api/download/recover/${FAKE_TOKEN}`,
      '/api/download/recover/<redacted>',
    ],
    [
      'the subscription claim link',
      `/account/claim?token=${FAKE_TOKEN}&kind=pass`,
      '/account/claim?token=<redacted>&kind=pass',
    ],
    [
      'the email change confirmation',
      `/account/email-change?token=${FAKE_TOKEN}`,
      '/account/email-change?token=<redacted>',
    ],
    [
      'an email click-through',
      `/r/email?t=${FAKE_TOKEN}&c=inactivity&to=/login`,
      '/r/email?t=<redacted>&c=inactivity&to=/login',
    ],
    [
      'the unsubscribe link',
      `/unsubscribe?uid=${FAKE_TOKEN}`,
      '/unsubscribe?uid=<redacted>',
    ],
    [
      'an OAuth callback',
      `/api/users/auth/google/callback?state=login&code=${FAKE_TOKEN}`,
      '/api/users/auth/google/callback?state=login&code=<redacted>',
    ],
    [
      'a password in the query',
      `/api/upload?password=${FAKE_TOKEN}&deck=Biology`,
      '/api/upload?password=<redacted>&deck=Biology',
    ],
    [
      'a secret in the query',
      `/hook?SECRET=${FAKE_TOKEN}`,
      '/hook?SECRET=<redacted>',
    ],
    [
      'a password nested in a return address encoded twice',
      `/login?redirect=%252Fupload%253Fstep%253D2%2526password%253D${FAKE_TOKEN}%2526lang%253Den`,
      '/login?redirect=%252Fupload%253Fstep%253D2%2526password%253D<redacted>%2526lang%253Den',
    ],
    [
      'a secret nested in a return address encoded three times',
      `/login?redirect=%25252Fhook%25253Fsecret%25253D${FAKE_TOKEN}`,
      '/login?redirect=%25252Fhook%25253Fsecret%25253D<redacted>',
    ],
    [
      'a sign-in link nested in an encoded return address',
      `/login?redirect=%2Fauth%2Fmagic%3Ftoken%3D${FAKE_TOKEN}%26redirect%3D%252Fupload`,
      '/login?redirect=%2Fauth%2Fmagic%3Ftoken%3D<redacted>%26redirect%3D%252Fupload',
    ],
  ])('removes the credential from %s', (_shape, url, redacted) => {
    expect(redactUrlCredentials(url)).toBe(redacted);
  });

  it.each([
    [
      'a reset link encoded in a return address',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}`,
      '/login?redirect=%2Fusers%2Fr%2F<redacted>',
    ],
    [
      'a reset link encoded twice in a return address',
      `/login?redirect=%252Fusers%252Fr%252F${FAKE_TOKEN}`,
      '/login?redirect=%252Fusers%252Fr%252F<redacted>',
    ],
    [
      'a share link encoded in a return address',
      `/login?next=%2Fs%2F${FAKE_TOKEN}&lang=en`,
      '/login?next=%2Fs%2F<redacted>&lang=en',
    ],
    [
      'a sign-in link encoded twice in a return address',
      `/login?redirect=%252Fauth%252Fmagic%253Ftoken%253D${FAKE_TOKEN}%2526redirect%253D%25252Fupload`,
      '/login?redirect=%252Fauth%252Fmagic%253Ftoken%253D<redacted>%2526redirect%253D%25252Fupload',
    ],
    [
      'a reset link encoded in a return address after a malformed value',
      `/login?q=100%&redirect=%2Fapi%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fstep%3D2`,
      '/login?q=100%&redirect=%2Fapi%2Fusers%2Fr%2F<redacted>%3Fstep%3D2',
    ],
    [
      'tokens at two encoding depths in one return address',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fnext%3D%252Fs%252F${SECOND_FAKE_TOKEN}`,
      '/login?redirect=%2Fusers%2Fr%2F<redacted>%3Fnext%3D%252Fs%252F<redacted>',
    ],
  ])('removes the token from %s', (_shape, url, redacted) => {
    expect(redactUrlCredentials(url)).toBe(redacted);
  });

  it.each([
    ['a trailing %', `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fa%3D%`],
    ['a trailing %2', `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fa%3D%2`],
    [
      'a trailing %252',
      `/login?redirect=%2Fusers%2Fr%2F${FAKE_TOKEN}%3Fa%3D%252`,
    ],
    ['a leading %2', `/login?redirect=%2%2Fusers%2Fr%2F${FAKE_TOKEN}`],
  ])(
    'removes the token from a value with %s that cannot be decoded',
    (_shape, url) => {
      const redacted = redactUrlCredentials(url);

      expect(redacted).not.toContain(FAKE_TOKEN);
      expect(redacted).toContain('%2Fusers%2Fr%2F<redacted>');
    }
  );

  it.each([
    '/login?redirect=%2Fupload%3Fstep%3D2%26lang%3Den',
    '/login?redirect=%252Fupload%253Fstep%253D2',
    '/login?redirect=%2Fdocs%2Fs%2Fgetting-started',
    '/search?q=caf%C3%A9%20au%20lait',
    '/search?q=%E0%A4%A&page=2',
    '/search?q=100%',
  ])('leaves the encoded value in %s byte for byte', (url) => {
    expect(redactUrlCredentials(url)).toBe(url);
  });

  it('keeps the confirm step of the magic link, which carries no token in its path', () => {
    expect(redactUrlCredentials('/api/users/magic/confirm')).toBe(
      '/api/users/magic/confirm'
    );
  });

  it.each([
    '/api/upload/jobs?status=done',
    '/api/users/magic-link',
    '/pricing?ref=mcp&k=pass&a=control',
    '/api/notion/pages?start=10&dt=2',
    '/account?password_reset=sent&secrets=3',
    '/login?redirect=%252Fupload%253Fpasswords%253D2',
  ])('leaves %s as it is', (url) => {
    expect(redactUrlCredentials(url)).toBe(url);
  });

  it.each([
    ['the share page', `/s/${FAKE_TOKEN}`, '/s/<redacted>'],
    [
      'the share cards lookup',
      `/api/shares/${FAKE_TOKEN}/cards`,
      '/api/shares/<redacted>/cards',
    ],
    [
      'a share media file',
      `/api/shares/${FAKE_TOKEN}/media/image.png`,
      '/api/shares/<redacted>/media/image.png',
    ],
    ['the Ankify session link', `/v/${FAKE_TOKEN}/`, '/v/<redacted>/'],
    ['a deck download page', `/download/${FAKE_TOKEN}`, '/download/<redacted>'],
    [
      'a deck download file',
      `/download/${FAKE_TOKEN}/deck.apkg`,
      '/download/<redacted>/deck.apkg',
    ],
    [
      'a bulk deck download',
      `/download/${FAKE_TOKEN}/bulk`,
      '/download/<redacted>/bulk',
    ],
  ])('removes the bearer token from %s', (_shape, url, redacted) => {
    expect(redactUrlCredentials(url)).toBe(redacted);
  });

  it('removes a share token from the request line and the referrer', () => {
    const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET /api/shares/${FAKE_TOKEN}/cards HTTP/1.1" 200 12 "https://2anki.net/s/${FAKE_TOKEN}" "Mozilla/5.0"`;

    const redacted = redactUrlCredentials(line);

    expect(redacted).not.toContain(FAKE_TOKEN);
    expect(redacted).toContain(
      '"GET /api/shares/<redacted>/cards HTTP/1.1" 200'
    );
    expect(redacted).toContain('"https://2anki.net/s/<redacted>"');
  });

  it.each([
    '/docs/s/getting-started',
    '/api/notion/v/page-1',
    '/api/shares-stats/today',
    '/static/js/s/main.js',
    '/api/upload/jobs/42/download',
  ])('leaves the lookalike path %s as it is', (url) => {
    expect(redactUrlCredentials(url)).toBe(url);
  });

  it.each([
    [
      `/download/${FAKE_TOKEN}/deck.apkg`,
      `https://2anki.net/download/${FAKE_TOKEN}`,
      '"GET /download/<redacted>/deck.apkg HTTP/1.1" 200',
      '"https://2anki.net/download/<redacted>"',
    ],
    [
      `/api/download/recover/${FAKE_TOKEN}`,
      `https://2anki.net/checkout/resume?token=${FAKE_TOKEN}`,
      '"GET /api/download/recover/<redacted> HTTP/1.1" 200',
      '"https://2anki.net/checkout/resume?token=<redacted>"',
    ],
  ])(
    'removes the token from the request line %s and the referrer %s',
    (path, referrer, requestLine, referrerField) => {
      const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET ${path} HTTP/1.1" 200 12 "${referrer}" "Mozilla/5.0"`;

      const redacted = redactUrlCredentials(line);

      expect(redacted).not.toContain(FAKE_TOKEN);
      expect(redacted).toContain(requestLine);
      expect(redacted).toContain(referrerField);
    }
  );

  it('finishes a 256 KB header with no slash in linear time', () => {
    const header = 'a'.repeat(256 * 1024);
    const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET /x?q=${header} HTTP/1.1" 200 1 "-" "${header}"`;

    const started = performance.now();
    const redacted = redactUrlCredentials(line);
    const elapsedMs = performance.now() - started;

    expect(redacted).toBe(line);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it.each([
    ['encoded slashes', '%2F'],
    ['encoded host separators', '%3A%2F%2F'],
  ])('finishes a 256 KB run of %s in linear time', (_shape, unit) => {
    const text = unit.repeat(Math.floor((256 * 1024) / unit.length));

    const started = performance.now();
    const redacted = redactUrlCredentials(text);
    const elapsedMs = performance.now() - started;

    expect(redacted).toBe(text);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('removes every credential in a whole access log line', () => {
    const line = `127.0.0.1 - - [24/Dec/2026:10:00:00 +0000] "GET /api/users/magic/${FAKE_TOKEN} HTTP/1.1" 200 12 "https://2anki.net/auth/magic?token=${FAKE_TOKEN}" "Mozilla/5.0"`;

    const redacted = redactUrlCredentials(line);

    expect(redacted).not.toContain(FAKE_TOKEN);
    expect(redacted).toContain(
      '"GET /api/users/magic/<redacted> HTTP/1.1" 200'
    );
    expect(redacted).toContain(
      '"https://2anki.net/auth/magic?token=<redacted>"'
    );
  });
});
