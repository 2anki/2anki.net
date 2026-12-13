export type PlanUnlockMethod = 'email' | 'google' | 'apple' | 'microsoft';

export type PlanUnlockState =
  | { locked: false }
  | { locked: true; email: string; methods: PlanUnlockMethod[] };

const NOT_LOCKED: PlanUnlockState = { locked: false };

const KNOWN_METHODS: ReadonlySet<string> = new Set([
  'email',
  'google',
  'apple',
  'microsoft',
]);

function isMethod(value: unknown): value is PlanUnlockMethod {
  return typeof value === 'string' && KNOWN_METHODS.has(value);
}

function readState(body: unknown): PlanUnlockState {
  if (typeof body !== 'object' || body == null) return NOT_LOCKED;
  const { locked, email, methods } = body as Record<string, unknown>;
  if (locked !== true || typeof email !== 'string' || email === '') {
    return NOT_LOCKED;
  }
  return {
    locked: true,
    email,
    methods: Array.isArray(methods) ? methods.filter(isMethod) : [],
  };
}

export async function getPlanUnlock(): Promise<PlanUnlockState> {
  const response = await fetch('/api/users/me/plan-unlock', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) return NOT_LOCKED;
  return readState(await response.json().catch(() => null));
}
