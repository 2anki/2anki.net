const RETIRED_PASSWORD_PREFIX = 'retired:';

// Passwords set before bcryptjs 3 (May 2026) are stored as $2a$ and still work.
const BCRYPT_HASH = /^\$2[aby]\$/;

export type SignInNote = 'passwordRetired' | 'google';

export function retiredPassword(
  earlierHash: string | null | undefined
): string {
  return `${RETIRED_PASSWORD_PREFIX}${earlierHash ?? ''}`;
}

export function isRetiredPassword(stored: unknown): stored is string {
  return (
    typeof stored === 'string' && stored.startsWith(RETIRED_PASSWORD_PREFIX)
  );
}

function earlierHashOf(retired: string): string {
  return retired.slice(RETIRED_PASSWORD_PREFIX.length);
}

// Why no password signs this account in, told only to its mailbox: the sign-in
// response is the same for every address (#5816).
export function signInNoteFor(stored: unknown): SignInNote | undefined {
  const set = isRetiredPassword(stored) ? earlierHashOf(stored) : stored;
  if (typeof set !== 'string' || set.length === 0) {
    return undefined;
  }
  if (!BCRYPT_HASH.test(set)) {
    return 'google';
  }
  return isRetiredPassword(stored) ? 'passwordRetired' : undefined;
}
