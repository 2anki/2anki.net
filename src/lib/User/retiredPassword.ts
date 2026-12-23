const RETIRED_PASSWORD_PREFIX = 'retired:';

export type LoginFailureHint = 'password_retired' | 'google';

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

async function typedTheRetiredPassword(
  stored: string,
  attempted: string,
  compare: (plain: string, hash: string) => Promise<boolean>
): Promise<boolean> {
  const earlierHash = earlierHashOf(stored);
  return earlierHash.length > 0 && (await compare(attempted, earlierHash));
}

export async function loginFailureHint(
  stored: unknown,
  attempted: string,
  compare: (plain: string, hash: string) => Promise<boolean>
): Promise<LoginFailureHint | undefined> {
  if (isRetiredPassword(stored)) {
    return (await typedTheRetiredPassword(stored, attempted, compare))
      ? 'password_retired'
      : undefined;
  }
  if (typeof stored === 'string' && !stored.startsWith('$2b$')) {
    return 'google';
  }
  return undefined;
}
