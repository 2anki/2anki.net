import { InvalidRequestError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

import { assertValidRedirectUris } from './redirectUris';

const PREFIX = 'https://claude.ai/';

describe('assertValidRedirectUris length cap', () => {
  it.each([
    ['exactly 2048 characters', `${PREFIX}${'a'.repeat(2048 - PREFIX.length)}`],
    [
      'a long query string under the cap',
      `${PREFIX}cb?state=${'x'.repeat(2000)}`,
    ],
  ])('accepts a redirect URI of %s', (_, uri) => {
    expect(uri.length).toBeLessThanOrEqual(2048);
    expect(() => assertValidRedirectUris([uri])).not.toThrow();
  });

  it('rejects a redirect URI of 2049 characters', () => {
    const uri = `${PREFIX}${'a'.repeat(2049 - PREFIX.length)}`;
    expect(uri).toHaveLength(2049);
    expect(() => assertValidRedirectUris([uri])).toThrow(InvalidRequestError);
  });
});
