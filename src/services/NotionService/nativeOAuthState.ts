const NATIVE_PREFIX = 'native';

export function isNativeOAuthState(state: string | undefined): boolean {
  return (
    state === NATIVE_PREFIX || (state?.startsWith(`${NATIVE_PREFIX}:`) ?? false)
  );
}
