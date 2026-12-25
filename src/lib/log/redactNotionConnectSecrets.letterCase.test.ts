import { redactNotionConnectSecrets } from './redactNotionConnectSecrets';

const SECRET = 'q7Jc0f3uV1x2y3z4A5B6C7D8E9F0a1b2c3d4e5f6g7h';

describe('redactNotionConnectSecrets challenge key letter case', () => {
  it.each([
    ['Challenge', '?Challenge='],
    ['CHALLENGE', '?CHALLENGE='],
    ['an encoded Challenge', '%3FChallenge%3D'],
  ])('removes the value of a %s key', (_case, key) => {
    expect(
      redactNotionConnectSecrets(`/api/notion/get-notion-link${key}${SECRET}`)
    ).toBe(`/api/notion/get-notion-link${key}<redacted>`);
  });
});
