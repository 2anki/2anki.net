const RETIRED_PASSWORD_PREFIX = 'retired:';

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

export function earlierHashOf(retired: string): string {
  return retired.slice(RETIRED_PASSWORD_PREFIX.length);
}

// Why no password signs this account in, told only to its mailbox: the sign-in
// response is the same for every address (#5816).
export function signInNoteFor(stored: unknown): SignInNote | undefined {
  const set = isRetiredPassword(stored) ? earlierHashOf(stored) : stored;
  if (typeof set !== 'string' || set.length === 0) {
    return undefined;
  }
  if (!set.startsWith('$2b$')) {
    return 'google';
  }
  return isRetiredPassword(stored) ? 'passwordRetired' : undefined;
}
