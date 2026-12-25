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

describe('redactNotionConnectSecrets on percent-encoded addresses', () => {
  const escapeAtDepth = (hex: string, depth: number): string =>
    `%${'25'.repeat(depth - 1)}${hex}`;

  it.each([1, 2, 3])(
    'removes a challenge nested in a return address at encoding depth %i',
    (depth) => {
      const slash = escapeAtDepth('2F', depth);
      const query = escapeAtDepth('3F', depth);
      const equals = escapeAtDepth('3D', depth);
      const and = escapeAtDepth('26', depth);
      const prefix = `/login?redirect=${slash}api${slash}notion${slash}get-notion-link${query}client${equals}native${and}challenge${equals}`;
      const suffix = `${and}lang${equals}en`;

      expect(redactNotionConnectSecrets(`${prefix}${SECRET}${suffix}`)).toBe(
        `${prefix}<redacted>${suffix}`
      );
    }
  );

  it.each([1, 2, 3])(
    'removes a native state nested in a return address at encoding depth %i',
    (depth) => {
      const query = escapeAtDepth('3F', depth);
      const equals = escapeAtDepth('3D', depth);
      const colon = escapeAtDepth('3A', depth);
      const and = escapeAtDepth('26', depth);
      const prefix = `/login?redirect=${escapeAtDepth('2F', depth)}callback${query}state${equals}native${colon}`;
      const suffix = `${and}code${equals}abc`;

      expect(redactNotionConnectSecrets(`${prefix}${SECRET}${suffix}`)).toBe(
        `${prefix}<redacted>${suffix}`
      );
    }
  );

  it.each([
    ['a trailing %', '', '%'],
    ['a trailing %2', '', '%2'],
    ['a trailing %252', '', '%252'],
    ['a leading %2', '%2', ''],
  ])(
    'removes an encoded challenge beside %s that cannot be decoded',
    (_case, before, after) => {
      const prefix = `/login?redirect=${before}%252Fapi%252Fnotion%252Fget-notion-link%253Fchallenge%253D`;

      expect(redactNotionConnectSecrets(`${prefix}${SECRET}${after}`)).toBe(
        `${prefix}<redacted>`
      );
    }
  );

  it.each([
    '/login?redirect=%252Fapi%252Fnotion%252Fconnect%253Fstate%253Dconnect%253A3f0c',
    '/login?redirect=%25253Fchallenged%25253Dyes',
    '/search?q=state%253Dnative%2520mode',
    '/login?redirect=%252Fapi%252Fnotion%25',
  ])('leaves the encoded value in %s byte for byte', (url) => {
    expect(redactNotionConnectSecrets(url)).toBe(url);
  });
});
