import { vi } from 'vitest';

import { AppleTokenRevocationService } from './AppleTokenRevocationService';

describe('AppleTokenRevocationService', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs a successful revoke with the user and trigger, never the token', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const apple = { revokeAppleToken: vi.fn().mockResolvedValue(true) };
    const service = new AppleTokenRevocationService(
      {
        findRefreshTokenByUserAndProvider: vi
          .fn()
          .mockResolvedValue('apple-refresh-ok'),
      },
      apple,
      'account_deletion'
    );

    await service.revokeForUser(42);

    expect(apple.revokeAppleToken).toHaveBeenCalledWith('apple-refresh-ok');
    expect(info).toHaveBeenCalledWith('[apple-revoke] token revoked', {
      userId: 42,
      trigger: 'account_deletion',
    });
  });

  it('resolves and logs a summary when reading the stored token fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const apple = { revokeAppleToken: vi.fn() };
    const service = new AppleTokenRevocationService(
      {
        findRefreshTokenByUserAndProvider: vi
          .fn()
          .mockRejectedValue(new Error('connection refused')),
      },
      apple,
      'inactive_deletion'
    );

    await expect(service.revokeForUser(9)).resolves.toBeUndefined();

    expect(apple.revokeAppleToken).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      '[apple-revoke] token revoke failed',
      expect.objectContaining({
        userId: 9,
        trigger: 'inactive_deletion',
        cause: expect.objectContaining({ message: 'connection refused' }),
      })
    );
  });
});
