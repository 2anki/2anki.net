import { redactUrlCredentials } from './redactUrlCredentials';
import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';

describe('redactUrlCredentials with an & encoded inside the value', () => {
  it.each(['password', 'token', 'code', 'secret'])(
    'masks the whole %s value when an encoded & sits inside it',
    (key) => {
      expect(redactUrlCredentials(`/x?${key}=ab%26SeCrEt3&deck=1`)).toBe(
        `/x?${key}=<redacted>&deck=1`
      );
    }
  );

  it.each(['password', 'token', 'code', 'secret'])(
    'masks the whole nested %s value when an & encoded one level deeper sits inside it',
    (key) => {
      expect(
        redactUrlCredentials(
          `/login?redirect=%2Fx%253Fa%253D1%2526${key}%253Dab%252526SeCrEt4%2526deck%253D1`
        )
      ).toBe(
        `/login?redirect=%2Fx%253Fa%253D1%2526${key}%253D<redacted>%2526deck%253D1`
      );
    }
  );

  it.each([
    ['an & one level shallower', '%26deck%3D1'],
    ['a raw &', '&deck=1'],
  ])(
    'ends a nested value at %s and keeps the next parameter',
    (_shape, next) => {
      expect(
        redactUrlCredentials(`/login?redirect=%2526password%253DSeCrEt5${next}`)
      ).toBe(`/login?redirect=%2526password%253D<redacted>${next}`);
    }
  );

  it('masks the whole Notion connect challenge when an encoded & sits inside it', () => {
    expect(
      redactNotionConnectSecrets(
        '/api/notion/get-notion-link?challenge=ab%26SeCrEt6&client=native'
      )
    ).toBe('/api/notion/get-notion-link?challenge=<redacted>&client=native');
  });

  it.each([
    [
      'encoded equals with no &',
      `?password%253D${'%25'.repeat(50_000)}`,
      '?password%253D<redacted>',
    ],
    [
      'deep & runs',
      `?password%3D${'%252525'.repeat(30_000)}26`,
      '?password%3D<redacted>',
    ],
    [
      'repeated keys',
      '%26password%3Da'.repeat(20_000),
      '%26password%3D<redacted>'.repeat(20_000),
    ],
    [
      'an unterminated deep &',
      `?code%3D%${'25'.repeat(100_000)}`,
      '?code%3D<redacted>',
    ],
  ])('completes on a hostile input of %s', (_shape, text, expected) => {
    expect(redactUrlCredentials(text)).toBe(expected);
  });
});
