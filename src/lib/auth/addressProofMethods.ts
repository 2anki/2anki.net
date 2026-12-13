export type AddressProofMethod = 'email' | 'google' | 'apple' | 'microsoft';

type Env = Readonly<Record<string, string | undefined>>;

const isSet = (env: Env, ...names: string[]): boolean =>
  names.every((name) => (env[name] ?? '') !== '');

const PROOF_REQUIREMENTS: ReadonlyArray<
  [AddressProofMethod, readonly string[]]
> = [
  ['email', ['THE_HASHING_SECRET']],
  ['google', ['GOOGLE_CLIENT_ID', 'GOOGLE_REDIRECT_URI']],
  [
    'apple',
    [
      'APPLE_CLIENT_ID',
      'APPLE_TEAM_ID',
      'APPLE_KEY_ID',
      'APPLE_PRIVATE_KEY_B64',
    ],
  ],
  ['microsoft', ['MICROSOFT_CLIENT_ID', 'MICROSOFT_REDIRECT_URI']],
];

export function addressProofMethods(
  env: Env = process.env
): AddressProofMethod[] {
  return PROOF_REQUIREMENTS.filter(([, names]) => isSet(env, ...names)).map(
    ([method]) => method
  );
}
