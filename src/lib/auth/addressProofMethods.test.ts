import { addressProofMethods } from './addressProofMethods';

const GOOGLE = {
  GOOGLE_CLIENT_ID: 'google-client',
  GOOGLE_REDIRECT_URI: 'https://2anki.net/api/users/auth/google',
};
const MICROSOFT = {
  MICROSOFT_CLIENT_ID: 'microsoft-client',
  MICROSOFT_REDIRECT_URI: 'https://2anki.net/api/users/auth/microsoft',
};
const APPLE = {
  APPLE_CLIENT_ID: 'com.2anki.web',
  APPLE_TEAM_ID: 'team',
  APPLE_KEY_ID: 'key',
  APPLE_PRIVATE_KEY_B64: 'cHJpdmF0ZQ==',
};
const MAGIC_LINK = { THE_HASHING_SECRET: 'hashing-secret' };

describe('addressProofMethods', () => {
  it('offers every way in when all of them are configured', () => {
    expect(
      addressProofMethods({ ...MAGIC_LINK, ...GOOGLE, ...MICROSOFT, ...APPLE })
    ).toEqual(['email', 'google', 'apple', 'microsoft']);
  });

  it('offers nothing when nothing is configured', () => {
    expect(addressProofMethods({})).toEqual([]);
  });

  it.each([
    ['GOOGLE_CLIENT_ID', 'google'],
    ['GOOGLE_REDIRECT_URI', 'google'],
    ['MICROSOFT_CLIENT_ID', 'microsoft'],
    ['MICROSOFT_REDIRECT_URI', 'microsoft'],
    ['APPLE_CLIENT_ID', 'apple'],
    ['APPLE_TEAM_ID', 'apple'],
    ['APPLE_KEY_ID', 'apple'],
    ['APPLE_PRIVATE_KEY_B64', 'apple'],
    ['THE_HASHING_SECRET', 'email'],
  ])('leaves out %s-dependent %s when it is empty', (variable, method) => {
    const env: Record<string, string> = {
      ...MAGIC_LINK,
      ...GOOGLE,
      ...MICROSOFT,
      ...APPLE,
      [variable]: '',
    };

    expect(addressProofMethods(env)).not.toContain(method);
    expect(addressProofMethods(env)).toHaveLength(3);
  });
});
