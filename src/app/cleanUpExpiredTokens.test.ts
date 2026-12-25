import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

import { cleanUpExpiredTokens } from './cleanUpExpiredTokens';

describe('cleanUpExpiredTokens', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs how many expired tokens each store removed', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await cleanUpExpiredTokens([
      { label: 'magic token', deleteExpired: () => Promise.resolve(2) },
      { label: 'access token', deleteExpired: () => Promise.resolve(0) },
    ]);

    expect(info.mock.calls).toEqual([['Cleaned up 2 expired magic token(s)']]);
  });

  it('resolves and logs when a store cannot delete, so boot does not crash', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const failure = new Error('canceling statement due to statement timeout');
    const accessTokens = vi.fn().mockResolvedValue(3);

    await expect(
      cleanUpExpiredTokens([
        { label: 'magic token', deleteExpired: () => Promise.reject(failure) },
        { label: 'access token', deleteExpired: accessTokens },
      ])
    ).resolves.toBeUndefined();

    expect(accessTokens).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      '[startup] expired magic token cleanup failed',
      failure
    );
  });

  it('is what server.ts runs for the magic and access token stores', () => {
    const serverSource = fs.readFileSync(
      path.join(__dirname, '..', 'server.ts'),
      'utf8'
    );

    expect(serverSource).toContain('void cleanUpExpiredTokens([');
    expect(serverSource).not.toMatch(/\)\.deleteExpired\(\)\.then\(/);
  });
});
