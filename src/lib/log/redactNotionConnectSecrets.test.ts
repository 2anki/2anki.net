import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';

const SECRET = 'q7Jc0f3uV1x2y3z4A5B6C7D8E9F0a1b2c3d4e5f6g7h';

describe('redactNotionConnectSecrets', () => {
  it('removes the challenge from a get-notion-link URL and keeps the rest', () => {
    expect(
      redactNotionConnectSecrets(
        `/api/notion/get-notion-link?client=native&challenge=${SECRET}`
      )
    ).toBe('/api/notion/get-notion-link?client=native&challenge=<redacted>');
  });

  it.each([
    ['a literal colon', `native:${SECRET}`],
    ['an encoded colon', `native%3A${SECRET}`],
    ['a lowercase encoded colon', `native%3a${SECRET}`],
  ])('removes a native state written with %s', (_case, state) => {
    const redacted = redactNotionConnectSecrets(
      `/api/notion/connect?code=abc&state=${state}`
    );

    expect(redacted).not.toContain(SECRET);
    expect(redacted).toMatch(
      /^\/api\/notion\/connect\?code=abc&state=native(:|%3A|%3a)<redacted>$/
    );
  });

  it('stops at the next query parameter', () => {
    expect(
      redactNotionConnectSecrets(
        `/api/notion/connect?state=native:${SECRET}&code=abc`
      )
    ).toBe('/api/notion/connect?state=native:<redacted>&code=abc');
  });

  it.each([
    '/api/notion/connect?code=abc&state=connect:3f0c',
    '/api/users/auth/notion?state=login:3f0c',
    '/api/upload/jobs?challenged=yes',
  ])('leaves %s as it is', (url) => {
    expect(redactNotionConnectSecrets(url)).toBe(url);
  });
});
