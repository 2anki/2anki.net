import { describe, expect, it } from 'vitest';
import deCommon from './common.json';

describe('German sign-up link label', () => {
  it('reads Kostenlos registrieren', () => {
    expect(deCommon.auth.login.signUpFree).toBe('Kostenlos registrieren');
  });
});
