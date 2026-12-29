import { afterEach, describe, expect, it, vi } from 'vitest';

import { attemptDelete } from './attemptDelete';

const failingWith = (status: number) => () =>
  Promise.reject(
    Object.assign(new Error(`Failed to delete upload: ${status}`), { status })
  );

describe('attemptDelete', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a deleted outcome when the delete resolves', async () => {
    await expect(attemptDelete(() => Promise.resolve())).resolves.toEqual({
      kind: 'deleted',
    });
  });

  it('treats a 404 as already deleted', async () => {
    await expect(attemptDelete(failingWith(404))).resolves.toEqual({
      kind: 'deleted',
    });
  });

  it('hands a 401 back as signed out with the original error', async () => {
    const outcome = await attemptDelete(failingWith(401));

    expect(outcome).toMatchObject({
      kind: 'signedOut',
      error: { status: 401 },
    });
  });

  it.each([
    ['a server error', failingWith(500)],
    ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('reports %s as failed', async (_label, remove) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null)));

    await expect(attemptDelete(remove)).resolves.toEqual({ kind: 'failed' });
  });
});
