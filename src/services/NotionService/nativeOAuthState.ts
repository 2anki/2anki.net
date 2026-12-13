const NATIVE_PREFIX = 'native';

export function isNativeOAuthState(state: string | undefined): boolean {
  return (
    state === NATIVE_PREFIX || (state?.startsWith(`${NATIVE_PREFIX}:`) ?? false)
  );
}

export function nativeOAuthState(secret: string): string {
  return `${NATIVE_PREFIX}:${secret}`;
}

export function nativeOAuthStateSecret(state: string): string | undefined {
  return state.startsWith(`${NATIVE_PREFIX}:`)
    ? state.slice(NATIVE_PREFIX.length + 1)
    : undefined;
}
