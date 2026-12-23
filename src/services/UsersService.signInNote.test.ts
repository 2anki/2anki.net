import { vi } from 'vitest';

import type { IMagicTokenRepository } from '../data_layer/MagicTokenRepository';
import type UsersRepository from '../data_layer/UsersRepository';
import { retiredPassword } from '../lib/User/retiredPassword';
import type { IEmailService } from './EmailService/EmailService';
import UsersService from './UsersService';

describe('requestMagicLink passes on why the account has no working password', () => {
  beforeEach(() => vi.stubEnv('THE_HASHING_SECRET', 'test-secret'));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['a legacy Google account', 'legacy-google-password', 'google'],
    [
      'a retired password',
      retiredPassword('$2b$12$earlier'),
      'passwordRetired',
    ],
    ['a working password', '$2b$12$stored', undefined],
    ['a working password from before May 2026', '$2a$12$stored', undefined],
    [
      'a retired password from before May 2026',
      retiredPassword('$2a$12$earlier'),
      'passwordRetired',
    ],
  ])('%s', async (_label, password, note) => {
    const sendMagicLinkEmail = vi.fn().mockResolvedValue({ suppressed: false });
    const service = new UsersService(
      {
        getByEmail: vi
          .fn()
          .mockResolvedValue({ id: 5, email: 'owner@example.com', password }),
      } as unknown as UsersRepository,
      { sendMagicLinkEmail } as unknown as IEmailService,
      {
        countRecentByOwner: vi.fn().mockResolvedValue(0),
        create: vi.fn().mockResolvedValue(undefined),
      } as unknown as IMagicTokenRepository
    );

    await service.requestMagicLink('owner@example.com', 'login');

    expect(sendMagicLinkEmail).toHaveBeenCalledWith(
      'owner@example.com',
      expect.any(String),
      'login',
      undefined,
      note
    );
  });
});
