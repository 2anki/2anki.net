import { afterEach, describe, expect, it, vi } from 'vitest';

import { redirectOnError } from './redirectOnError';

describe('redirectOnError', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends a 401 from a deck delete to log in without reporting it', () => {
    const location = { href: '/downloads' };
    const fetchSpy = vi.fn();
    vi.stubGlobal('location', location);
    vi.stubGlobal('fetch', fetchSpy);

    redirectOnError(
      Object.assign(new Error('Failed to delete upload: 401'), {
        status: 401,
        method: 'DELETE',
      })
    );

    expect(location.href).toBe('/login#login');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
